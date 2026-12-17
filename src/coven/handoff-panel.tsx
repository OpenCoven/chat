import { useCallback, useEffect, useRef, useState } from 'react';
import { Disclosure, FamButton } from '../design/familiars-ui';
import type { CovenHandoff } from '../lib/coven-runtime';
import { handoffStatusText, handoffTurn } from './handoff';
import type { HandoffFamiliar } from './handoff-dialog';
import { formatAbsoluteTime, formatRelativeTime } from './relative-time';
import './handoff-panel.css';

export type HandoffPanelProps = Readonly<{
  familiarId: string;
  familiars: readonly HandoffFamiliar[];
  listHandoffs: (familiarId: string) => Promise<CovenHandoff[]>;
  /** Changes when a handoff starts and whenever a run ends, so each state is read. */
  refreshKey: unknown;
  onOpenChat: (familiarId: string) => void;
  /** Appends the result to this familiar's draft as a quote. Returns why it couldn't. */
  onAddResult: (result: string) => string | undefined;
}>;

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; handoffs: CovenHandoff[] }
  | { kind: 'error'; message: string };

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
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [notice, setNotice] = useState('');
  const name = (id: string) => {
    const familiar = familiars.find((item) => item.id === id);
    return familiar ? familiar.name : id;
  };

  const cancelRead = useRef(() => {});
  const read = useCallback(() => {
    cancelRead.current();
    let current = true;
    setLoad((previous) => (previous.kind === 'ready' ? previous : { kind: 'loading' }));
    listHandoffs(familiarId).then(
      (handoffs) => {
        if (current) setLoad({ kind: 'ready', handoffs });
      },
      (failure: unknown) => {
        if (current)
          setLoad({
            kind: 'error',
            message: failure instanceof Error ? failure.message : String(failure),
          });
      },
    );
    cancelRead.current = () => {
      current = false;
    };
    return cancelRead.current;
  }, [familiarId, listHandoffs]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a handoff starting or a run ending is the signal to read again.
  useEffect(() => read(), [read, refreshKey]);

  if (load.kind === 'loading')
    return (
      <div className="coven-details fr-card fr-card--lift">
        <p>Reading handoffs…</p>
      </div>
    );
  if (load.kind === 'error')
    return (
      <div className="coven-details fr-card fr-card--lift" role="alert">
        <p>Chat couldn't read its handoffs, so this list may be missing some. {load.message}</p>
        <FamButton size="sm" onClick={() => read()}>
          Try again
        </FamButton>
      </div>
    );
  if (!load.handoffs.length)
    return (
      <div className="coven-details fr-card fr-card--lift">
        <p>
          No handoffs yet. Use Hand off… beside Add context to pass work from this chat to another
          familiar.
        </p>
      </div>
    );

  return (
    <div className="fr-stack coven-handoffs">
      {notice ? <output className="coven-handoff-notice">{notice}</output> : null}
      <ul className="coven-handoff-list" aria-label="Handoffs">
        {load.handoffs.map((handoff) => {
          const sent = handoff.fromFamiliarId === familiarId;
          const other = sent ? handoff.toFamiliarId : handoff.fromFamiliarId;
          const receiver = name(handoff.toFamiliarId);
          const { brief, result } = handoffTurn(handoff);
          const started = new Date(handoff.startedMs).toISOString();
          return (
            <li key={handoff.runId} className="coven-handoff-item fr-card fr-card--lift">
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
                  <p>{brief}</p>
                </Disclosure>
              ) : null}
              {result ? (
                <Disclosure
                  className="coven-handoff-item-text"
                  label={`${receiver}’s reply`}
                  defaultOpen={sent}
                >
                  <p>{result}</p>
                </Disclosure>
              ) : null}
              {handoff.tooLarge ? (
                <p className="coven-handoff-item-hint">
                  This turn is too long to show here. Open {receiver}’s chat to read it.
                </p>
              ) : null}
              {handoff.unreadable ? (
                <p className="coven-handoff-item-hint">
                  Chat couldn't read this turn. Open {receiver}’s chat to read it there.
                </p>
              ) : null}
              <div className="coven-handoff-item-actions">
                <FamButton size="sm" onClick={() => onOpenChat(other)}>
                  {`Open ${name(other)}’s chat`}
                </FamButton>
                {sent && result && handoff.status !== 'working' ? (
                  <FamButton
                    size="sm"
                    onClick={() => setNotice(onAddResult(result) ?? 'Added to your message.')}
                  >
                    Add result to message
                  </FamButton>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
