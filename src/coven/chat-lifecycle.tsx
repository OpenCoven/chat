import { useEffect, useId, useRef, useState } from 'react';
import { Dialog, DialogBody, DialogFooter, DialogHeader } from '../design/dialog';
import { FamButton } from '../design/familiars-ui';
import { Notice } from '../design/inspector';
import type { ChatLifecycle } from '../lib/coven-runtime';
import './chat-lifecycle.css';

type LifecycleProps = {
  id: string;
  title: string;
  archived: boolean;
  cliArchived?: boolean;
  disabled: boolean;
  pending: boolean;
  error: string;
  onChange: (next: ChatLifecycle) => void;
};

function ArchiveButton({
  restore,
  descriptionId,
  error,
  disabled,
  pending,
  onChange,
}: Pick<LifecycleProps, 'disabled' | 'pending' | 'onChange'> & {
  restore: boolean;
  descriptionId?: string;
  error?: string;
}) {
  // Pending is shared with Delete. Only the initiating button stays focusable.
  const [requested, setRequested] = useState(false);
  const [failure, setFailure] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    if (requested && !pending) {
      if (started.current) setFailure(error);
      setRequested(false);
    }
    if (!error || pending) setFailure(undefined);
    started.current = requested && pending;
  }, [error, pending, requested]);
  const running = requested && pending;
  return (
    <>
      <FamButton
        size="sm"
        busy={running}
        aria-describedby={descriptionId}
        aria-busy={running || undefined}
        aria-disabled={running || undefined}
        disabled={!running && (disabled || pending)}
        onClick={() => {
          if (disabled || pending) return;
          setRequested(true);
          onChange(restore ? 'active' : 'archived');
        }}
      >
        {restore ? 'Restore chat' : 'Archive chat'}
      </FamButton>
      {failure && failure === error && (
        <p className="fr-field-error coven-archive-failure" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

/** The header's share of the lifecycle: restore a locally archived chat to the sidebar. */
export function ChatLifecycleControls({
  archived,
  cliArchived,
  pending,
  disabled,
  onChange,
}: LifecycleProps) {
  const descriptionId = useId();
  if (!archived) return null;
  return (
    <div className="coven-lifecycle">
      <span id={descriptionId} className="coven-archived-label">
        {cliArchived ? 'Restore to sidebar · stays read-only' : 'Archived'}
      </span>
      <ArchiveButton
        restore
        descriptionId={descriptionId}
        disabled={disabled}
        pending={pending}
        onChange={onChange}
      />
    </div>
  );
}

/** Archive and Delete, at the bottom of the details panel's Overview. */
export function ChatLifecycleActions({
  id,
  title,
  archived,
  disabled,
  pending,
  error,
  onChange,
}: LifecycleProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Focus goes back to the Delete button once the dialog closes.
  const keep = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLParagraphElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  // `error` is the whole window's, so it counts as this deletion's only when it
  // is there as a deletion pressed in this opening settles.
  const attempt = useRef<'none' | 'pressed' | 'running'>('none');
  const [failure, setFailure] = useState('');
  useEffect(() => {
    if (pending) {
      if (attempt.current === 'pressed') {
        attempt.current = 'running';
        // Both footer buttons are disabled until the host settles.
        description.current?.focus();
      }
    } else if (attempt.current === 'running') {
      attempt.current = 'none';
      setFailure(error);
      if (
        error &&
        dialog.current?.open &&
        (document.activeElement === description.current || document.activeElement === document.body)
      ) {
        keep.current?.focus();
      }
    }
  }, [pending, error]);
  useEffect(() => {
    attempt.current = 'none';
    setFailure('');
    if (confirming) {
      dialog.current?.showModal();
      // The focusable description precedes the safe action in DOM order.
      keep.current?.focus();
    } else if (dialog.current?.open) dialog.current.close();
  }, [confirming]);
  // A navigation change must never transfer confirmation to another conversation.
  useEffect(() => {
    if (id) setConfirming(false);
  }, [id]);
  return (
    <div className="coven-lifecycle-actions">
      <div className="coven-lifecycle-buttons">
        {!archived && (
          <ArchiveButton
            restore={false}
            error={error}
            disabled={disabled}
            pending={pending}
            onChange={onChange}
          />
        )}
        <FamButton
          ref={trigger}
          variant="danger"
          size="sm"
          disabled={disabled}
          onClick={() => setConfirming(true)}
        >
          Delete chat
        </FamButton>
      </div>
      <Dialog
        ref={dialog}
        className="coven-delete-dialog"
        aria-busy={pending}
        aria-labelledby="coven-delete-title"
        aria-describedby={
          title ? 'coven-delete-chat coven-delete-description' : 'coven-delete-description'
        }
        onClose={() => {
          setConfirming(false);
          trigger.current?.focus();
        }}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          );
          const first = buttons[0];
          const last = buttons.at(-1);
          if (!first || !last) {
            event.preventDefault();
          } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <DialogHeader
          title="Delete chat from this app?"
          titleId="coven-delete-title"
          description={title}
          descriptionId="coven-delete-chat"
        />
        <DialogBody>
          <p id="coven-delete-description" ref={description} tabIndex={-1}>
            This permanently removes this chat and its saved local transcript from Chat. It cannot
            be restored. Coven keeps its own record of the session. This does not cancel a running
            agent.
          </p>
          {failure ? (
            <Notice tone="danger" title="This chat wasn’t deleted" alert>
              {failure}
            </Notice>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <FamButton
            ref={keep}
            variant="ghost"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Keep chat
          </FamButton>
          <FamButton
            variant="danger"
            disabled={disabled || pending}
            onClick={() => {
              attempt.current = 'pressed';
              setFailure('');
              onChange('deleted');
            }}
          >
            {pending ? 'Deleting…' : 'Delete from Chat'}
          </FamButton>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
