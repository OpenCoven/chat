import { useEffect, useId, useRef, useState } from 'react';
import { FamButton } from '../design/familiars-ui';

import { FamiliarAvatar } from './familiar-avatar';
import { briefBytes, HANDOFF_PROMPT_LIMIT_BYTES, handoffPrompt } from './handoff';
import { closeModal, openModal } from './modal';
import './handoff-dialog.css';

/** A familiar as the layout names it: `name` is what the window shows. */
export type HandoffFamiliar = Readonly<{
  id: string;
  name: string;
  role?: string | undefined;
  avatarUrl?: string | undefined;
}>;

export type HandoffDialogProps = Readonly<{
  /** The familiar whose chat the work comes from. */
  from: Readonly<{ id: string; name: string }>;
  familiars: readonly HandoffFamiliar[];
  /** The brief starts as the composer's draft, quoted passages included. */
  initialBrief: string;
  /** Why a handoff can't be sent right now, in words that name what frees it. */
  blocked?: string;
  onSend: (toFamiliarId: string, brief: string) => void;
  onClose: () => void;
}>;

function displayName(familiar: HandoffFamiliar): string {
  return familiar.name;
}

/**
 * Hand off (#782): choose who takes the work, write the brief, then review the
 * exact text the receiving familiar will get before it is sent. Chat never
 * writes the brief; the one line it adds is shown in the review.
 */
export function HandoffDialog({
  from,
  familiars,
  initialBrief,
  blocked,
  onSend,
  onClose,
}: HandoffDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<'choose' | 'review'>('choose');
  const [to, setTo] = useState('');
  const [brief, setBrief] = useState(initialBrief);
  const titleId = useId();
  const briefId = useId();
  const candidates = familiars.filter((familiar) => familiar.id !== from.id);
  const receiver = candidates.find((familiar) => familiar.id === to);
  const bytes = briefBytes(brief);
  const tooLong = bytes > HANDOFF_PROMPT_LIMIT_BYTES;
  const ready = Boolean(receiver) && brief.trim().length > 0 && !tooLong;

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    openModal(node);
    node.querySelector<HTMLElement>('[data-handoff-focus]')?.focus();
    return () => closeModal(node);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: each step moves focus to its first control.
  useEffect(() => {
    const node = dialog.current;
    (
      node?.querySelector<HTMLElement>('input:checked') ??
      node?.querySelector<HTMLElement>('[data-handoff-focus]')
    )?.focus();
  }, [step]);

  function close() {
    if (dialog.current) closeModal(dialog.current);
  }

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop closes; Escape is the keyboard path, handled by the native dialog.
    <dialog
      ref={dialog}
      className="coven-handoff"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) closeModal(event.currentTarget);
      }}
    >
      <form
        className="coven-handoff-frame"
        onSubmit={(event) => {
          event.preventDefault();
          if (step === 'choose') {
            if (ready) setStep('review');
            return;
          }
          if (!receiver || blocked) return;
          onSend(receiver.id, brief);
          close();
        }}
      >
        <header className="coven-handoff-head">
          <h2 id={titleId}>
            {step === 'choose' ? `Hand off from ${from.name}` : 'Review handoff'}
          </h2>
          <p>
            {step === 'choose'
              ? 'Choose a familiar and write a brief. Bring their reply back from Handoffs.'
              : `This is exactly what ${receiver ? displayName(receiver) : 'they'} will get, in their own chat.`}
          </p>
        </header>
        {step === 'choose' ? (
          <div className="coven-handoff-body">
            {candidates.length ? (
              <fieldset className="coven-handoff-choices">
                <legend>Hand off to</legend>
                <div className="coven-handoff-options">
                  {candidates.map((familiar, index) => (
                    <label key={familiar.id} className="coven-handoff-choice">
                      <input
                        type="radio"
                        name="handoff-receiver"
                        value={familiar.id}
                        checked={to === familiar.id}
                        onChange={() => setTo(familiar.id)}
                        {...(index === 0 ? { 'data-handoff-focus': true } : {})}
                      />
                      {/* The name is right beside it; spoken, the initial read "F Finch". */}
                      <span aria-hidden="true">
                        <FamiliarAvatar
                          name={displayName(familiar)}
                          avatarUrl={familiar.avatarUrl}
                          size={22}
                        />
                      </span>
                      <span className="coven-handoff-choice-text">
                        <span className="coven-handoff-choice-name">{displayName(familiar)}</span>
                        <span className="coven-handoff-choice-id">
                          {familiar.role ? `${familiar.id} · ${familiar.role}` : familiar.id}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : (
              <p className="coven-handoff-note" data-handoff-focus tabIndex={-1}>
                There's no other familiar to hand this to. Add one in Coven, then choose Refresh
                local data in Settings → About.
              </p>
            )}
            <label className="coven-handoff-label" htmlFor={briefId}>
              Brief
            </label>
            <textarea
              id={briefId}
              className="coven-handoff-brief"
              value={brief}
              rows={8}
              onChange={(event) => setBrief(event.target.value)}
              placeholder="What should they do, and what do they need to know?"
            />
            {!tooLong && bytes >= HANDOFF_PROMPT_LIMIT_BYTES * 0.8 ? (
              <output className="coven-handoff-note">
                {(HANDOFF_PROMPT_LIMIT_BYTES - bytes).toLocaleString('en-US')} bytes left
              </output>
            ) : null}
            {tooLong ? (
              <output className="coven-handoff-warning">
                The brief is {bytes.toLocaleString('en-US')} bytes; a handoff carries up to{' '}
                {HANDOFF_PROMPT_LIMIT_BYTES.toLocaleString('en-US')}. Shorten it.
              </output>
            ) : null}
          </div>
        ) : (
          <div className="coven-handoff-body">
            <dl className="coven-handoff-summary">
              <div>
                <dt>To</dt>
                <dd>{receiver ? `${displayName(receiver)} (${receiver.id})` : ''}</dd>
              </div>
              <div>
                <dt>From</dt>
                <dd>{`${from.name}’s chat`}</dd>
              </div>
            </dl>
            <pre className="coven-handoff-preview" data-handoff-focus tabIndex={-1}>
              {receiver ? handoffPrompt(from.name, from.id, brief) : ''}
            </pre>
            {blocked ? <output className="coven-handoff-warning">{blocked}</output> : null}
          </div>
        )}
        <footer className="coven-handoff-actions">
          {step === 'choose' ? (
            <>
              <FamButton variant="ghost" onClick={close}>
                Cancel
              </FamButton>
              <FamButton variant="primary" type="submit" disabled={!ready}>
                Review handoff
              </FamButton>
            </>
          ) : (
            <>
              <FamButton variant="ghost" onClick={() => setStep('choose')}>
                Back
              </FamButton>
              <FamButton variant="primary" type="submit" disabled={Boolean(blocked)}>
                Send handoff
              </FamButton>
            </>
          )}
        </footer>
      </form>
    </dialog>
  );
}
