import { useEffect, useRef, useState } from 'react';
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

/** The header's share of the lifecycle: restore a locally archived chat to the sidebar. */
export function ChatLifecycleControls({
  archived,
  cliArchived,
  disabled,
  onChange,
}: LifecycleProps) {
  if (!archived) return null;
  return (
    <div className="coven-lifecycle">
      <span className="coven-archived-label">
        {cliArchived ? 'Restore to sidebar · stays read-only' : 'Archived'}
      </span>
      <FamButton size="sm" disabled={disabled} onClick={() => onChange('active')}>
        Restore chat
      </FamButton>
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
          <FamButton size="sm" disabled={disabled} onClick={() => onChange('archived')}>
            Archive chat
          </FamButton>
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
