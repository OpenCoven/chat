/**
 * The one sheet every modal in the window is drawn on.
 *
 * This is presentation only. Opening, closing, where focus goes and what
 * Escape does stay with the caller (src/coven/modal.ts), because they differ on
 * purpose: a link review returns focus to its link, a hand-off keeps its brief.
 */
import { type DialogHTMLAttributes, forwardRef, type ReactNode, type Ref } from 'react';
import { cx, FamIconButton } from './familiars-ui';

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

export const Dialog = forwardRef<
  HTMLDialogElement,
  DialogHTMLAttributes<HTMLDialogElement> & Readonly<{ size?: DialogSize }>
>(function Dialog({ size = 'md', className, children, onClose, ...rest }, ref) {
  return (
    <dialog
      ref={ref}
      className={cx('fr-dialog', `fr-dialog--${size}`, className)}
      onClose={(event) => {
        // `close` arrives a moment late. A development build opens, closes and
        // reopens a new dialog, so that late event would shut the reopened one.
        if (!event.currentTarget.open) onClose?.(event);
      }}
      {...rest}
    >
      {children}
    </dialog>
  );
});

type DialogHeaderProps = Readonly<{
  title: ReactNode;
  titleId?: string;
  /** One sentence under the title. */
  description?: ReactNode;
  descriptionId?: string;
  /** A glyph or badge before the title. */
  leading?: ReactNode;
  /** Icon buttons drawn before Close. */
  actions?: ReactNode;
  /** Draws the close button when given. */
  onClose?: () => void;
  closeLabel?: string;
  closeRef?: Ref<HTMLButtonElement>;
  closeDisabled?: boolean;
  /** A hairline under the header, for a body that scrolls. */
  divided?: boolean;
  className?: string;
}>;

export function DialogHeader({
  title,
  titleId,
  description,
  descriptionId,
  leading,
  actions,
  onClose,
  closeLabel = 'Close',
  closeRef,
  closeDisabled,
  divided,
  className,
}: DialogHeaderProps) {
  return (
    <header className={cx('fr-dialog-header', divided && 'fr-dialog-header--divided', className)}>
      {leading ?? null}
      <div className="fr-dialog-heading">
        <h2 id={titleId} className="fr-dialog-title">
          {title}
        </h2>
        {description ? (
          <p id={descriptionId} className="fr-dialog-description">
            {description}
          </p>
        ) : null}
      </div>
      {actions || onClose ? (
        <div className="fr-dialog-tools">
          {actions}
          {onClose ? (
            <FamIconButton
              ref={closeRef}
              icon="x"
              size="sm"
              label={closeLabel}
              disabled={closeDisabled}
              onClick={onClose}
            />
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

export function DialogBody({
  children,
  className,
}: Readonly<{ children: ReactNode; className?: string }>) {
  return <div className={cx('fr-dialog-body', className)}>{children}</div>;
}

/** Actions, trailing. The quiet way out comes first and the main action last. */
export function DialogFooter({
  children,
  note,
  divided,
  className,
}: Readonly<{ children: ReactNode; note?: ReactNode; divided?: boolean; className?: string }>) {
  return (
    <footer className={cx('fr-dialog-footer', divided && 'fr-dialog-footer--divided', className)}>
      {note ? <span className="fr-dialog-note">{note}</span> : null}
      {children}
    </footer>
  );
}
