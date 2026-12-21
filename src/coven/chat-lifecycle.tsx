import { useEffect, useRef, useState } from 'react';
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
        {cliArchived ? 'Restore to sidebar · stays read-only' : 'Archived · restore to send'}
      </span>
      <button
        type="button"
        className="fr-btn fr-btn--secondary"
        disabled={disabled}
        onClick={() => onChange('active')}
      >
        Restore chat
      </button>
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
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (confirming) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [confirming]);
  // A navigation change must never transfer confirmation to another conversation.
  useEffect(() => {
    if (id) setConfirming(false);
  }, [id]);
  return (
    <div className="coven-lifecycle-actions">
      <div className="coven-lifecycle-buttons">
        {!archived && (
          <button
            type="button"
            className="fr-btn fr-btn--secondary fr-btn--sm"
            disabled={disabled}
            onClick={() => onChange('archived')}
          >
            Archive chat
          </button>
        )}
        <button
          ref={trigger}
          type="button"
          className="fr-btn fr-btn--secondary fr-btn--sm coven-lifecycle-danger"
          disabled={disabled}
          onClick={() => setConfirming(true)}
        >
          Delete chat
        </button>
      </div>
      <dialog
        ref={dialog}
        className="coven-delete-dialog"
        aria-labelledby="coven-delete-title"
        aria-describedby="coven-delete-description"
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
        <h2 id="coven-delete-title">Delete chat from this app?</h2>
        <p>{title}</p>
        <p id="coven-delete-description">
          This permanently removes this chat and its saved local transcript from Chat. It cannot be
          restored. Coven keeps its own record of the session. This does not cancel a running agent.
        </p>
        {confirming && error && <p role="alert">{error}</p>}
        <div className="coven-delete-actions">
          <button
            type="button"
            className="fr-btn fr-btn--secondary"
            disabled={pending}
            onClick={() => setConfirming(false)}
          >
            Keep chat
          </button>
          <button
            type="button"
            className="fr-btn coven-delete-confirm"
            disabled={disabled}
            onClick={() => onChange('deleted')}
          >
            {pending ? 'Deleting...' : 'Delete from Chat'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
