import { useEffect, useId, useRef, useState } from 'react';
import { Radio, TextArea } from '../design/controls';
import { Dialog, DialogBody, DialogFooter, DialogHeader } from '../design/dialog';
import { FamButton } from '../design/familiars-ui';
import { Notice } from '../design/inspector';
import { FamiliarAvatar } from './familiar-avatar';
import {
  briefBytes,
  HANDOFF_PROMPT_LIMIT_BYTES,
  handoffPrompt,
  handoffSenderName,
} from './handoff';
import { closeModal, openModal } from './modal';
import './handoff-dialog.css';

/** A familiar as the layout names it: `name` is what the window shows. */
export type HandoffFamiliar = Readonly<{
  id: string;
  name: string;
  role?: string | undefined;
  emblemUrl?: string | undefined;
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
export function HandoffDialog(props: HandoffDialogProps) {
  // Never carry a reviewed brief or recipient into a different sender's chat.
  return <SenderHandoff key={props.from.id} {...props} />;
}

function SenderHandoff({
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
  const limitId = useId();
  const sender = handoffSenderName(from.name) || from.id;
  const candidates = familiars.filter((familiar) => familiar.id !== from.id);
  const receiver = candidates.find((familiar) => familiar.id === to);
  const unavailable =
    !receiver && step === 'review'
      ? 'This familiar is no longer available. Go back and choose another recipient.'
      : undefined;
  const bytes = briefBytes(brief);
  const nearLimit = bytes >= HANDOFF_PROMPT_LIMIT_BYTES * 0.8;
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
    // A click on the backdrop closes; Escape is the keyboard path, handled by the native dialog.
    <Dialog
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
          if (!receiver || blocked || !ready) return;
          // Close first: a closing dialog gives focus back to its opener.
          close();
          onSend(receiver.id, brief);
        }}
      >
        <DialogHeader
          title={step === 'choose' ? `Hand off from ${sender}` : 'Review handoff'}
          titleId={titleId}
          description={
            step === 'choose'
              ? 'Choose a familiar and write a brief. Bring their reply back from Handoffs.'
              : receiver
                ? `This is exactly what ${displayName(receiver)} will get, in their own chat.`
                : 'Your brief is still here.'
          }
        />
        {step === 'choose' ? (
          <DialogBody>
            {candidates.length ? (
              <fieldset className="coven-handoff-choices">
                <legend className="fr-field-label">Hand off to</legend>
                <div className="fr-card coven-handoff-options">
                  {candidates.map((familiar, index) => (
                    // biome-ignore lint/a11y/noLabelWithoutControl: Radio is the control.
                    <label key={familiar.id} className="coven-handoff-choice">
                      <Radio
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
                          emblemUrl={familiar.emblemUrl}
                          avatarUrl={familiar.avatarUrl}
                          size={24}
                        />
                      </span>
                      <span className="coven-handoff-choice-text">
                        <span className="coven-handoff-choice-name">{displayName(familiar)}</span>
                        <span className="fr-row-hint">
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
            <div className="fr-field">
              <label className="fr-field-label" htmlFor={briefId}>
                Brief
              </label>
              <TextArea
                id={briefId}
                className="coven-handoff-brief"
                value={brief}
                rows={6}
                aria-invalid={tooLong || undefined}
                aria-describedby={nearLimit ? limitId : undefined}
                onChange={(event) => setBrief(event.target.value)}
                placeholder="What should they do, and what do they need to know?"
              />
              {!tooLong && nearLimit ? (
                <output id={limitId} className="fr-field-hint">
                  {(HANDOFF_PROMPT_LIMIT_BYTES - bytes).toLocaleString('en-US')}{' '}
                  {HANDOFF_PROMPT_LIMIT_BYTES - bytes === 1 ? 'byte' : 'bytes'} left
                </output>
              ) : null}
              {tooLong ? (
                <output id={limitId} className="fr-field-error">
                  The brief is {bytes.toLocaleString('en-US')} bytes; a handoff carries up to{' '}
                  {HANDOFF_PROMPT_LIMIT_BYTES.toLocaleString('en-US')}. Shorten it.
                </output>
              ) : null}
            </div>
          </DialogBody>
        ) : (
          <DialogBody>
            <dl className="coven-handoff-summary">
              <dt>To</dt>
              <dd>{receiver ? `${displayName(receiver)} (${receiver.id})` : to}</dd>
              <dt>From</dt>
              <dd>{`${sender}’s chat`}</dd>
            </dl>
            <pre className="coven-handoff-preview" data-handoff-focus tabIndex={-1}>
              {handoffPrompt(from.name, from.id, brief)}
            </pre>
            {unavailable ? <Notice tone="warning" title={unavailable} role="status" /> : null}
            {blocked ? <Notice tone="warning" title={blocked} role="status" /> : null}
          </DialogBody>
        )}
        <DialogFooter>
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
              <FamButton variant="primary" type="submit" disabled={!ready || Boolean(blocked)}>
                Send handoff
              </FamButton>
            </>
          )}
        </DialogFooter>
      </form>
    </Dialog>
  );
}
