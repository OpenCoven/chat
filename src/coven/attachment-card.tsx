import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Dialog, DialogBody, DialogHeader } from '../design/dialog';
import { cx, FamButton, FamIconButton, RowButton } from '../design/familiars-ui';
import { formatAttachmentSize } from './attachments';
import { CopyButton } from './copy-button';
import { closeModal, openModal } from './modal';
import './attachment-card.css';

/** The file's extension as a short badge ("TS", "JSON"), or "TXT" when it has none. */
export function attachmentBadge(name: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  return (ext || 'txt').slice(0, 4).toUpperCase();
}

/** "84 lines": what a reader opening the file is in for. */
export function lineCount(text: string): string {
  const lines = text === '' ? 0 : text.replace(/\n$/, '').split('\n').length;
  return `${lines} ${lines === 1 ? 'line' : 'lines'}`;
}

export type AttachmentCardProps = Readonly<{
  name: string;
  size: number;
  text?: string | undefined;
  onRead?: (() => Promise<string>) | undefined;
  onRemove?: (() => void) | undefined;
}>;

/**
 * One attached file as a small card: its type, name, size and length. The card
 * opens a sheet with the whole file (click, or Space while focused, as in Finder).
 */
export function AttachmentCard({ name, size, text, onRead, onRemove }: AttachmentCardProps) {
  const [peek, setPeek] = useState<{ read?: (() => Promise<string>) | undefined } | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const meta = [formatAttachmentSize(size), text === undefined ? null : lineCount(text)]
    .filter(Boolean)
    .join(' · ');
  return (
    <span className="fr-card coven-attachment-card" data-preview={true}>
      <RowButton
        ref={opener}
        className="coven-attachment-face"
        aria-label={`Preview ${name}`}
        aria-haspopup="dialog"
        aria-keyshortcuts="Space"
        title="Preview (Space)"
        onClick={() => setPeek({ read: onRead })}
      >
        <span className="coven-attachment-badge" aria-hidden="true">
          {attachmentBadge(name)}
        </span>
        <span className="coven-attachment-copy">
          <span className="coven-attachment-name" title={name}>
            <AttachmentName name={name} />
          </span>
          <span className="coven-attachment-meta">{meta}</span>
        </span>
      </RowButton>
      {onRemove ? (
        <FamIconButton
          icon="x"
          size="xs"
          label={`Remove ${name}`}
          title={`Remove ${name}`}
          className="coven-attachment-remove"
          onClick={onRemove}
        />
      ) : null}
      {peek ? (
        <AttachmentPeek
          name={name}
          meta={meta}
          initialText={text}
          read={peek.read}
          onRemove={onRemove}
          onClose={() => {
            setPeek(null);
            opener.current?.focus();
          }}
        />
      ) : null}
    </span>
  );
}

function AttachmentPeek({
  name,
  meta,
  initialText,
  read,
  onRemove,
  onClose,
}: Readonly<{
  name: string;
  meta: string;
  initialText: string | undefined;
  read: (() => Promise<string>) | undefined;
  onRemove?: (() => void) | undefined;
  onClose: () => void;
}>) {
  const [text, setText] = useState(initialText);
  const [failed, setFailed] = useState(initialText === undefined && !read);
  useEffect(() => {
    if (initialText !== undefined || !read) return;
    let open = true;
    read().then(
      (contents) => {
        if (open) setText(contents);
      },
      () => {
        if (open) setFailed(true);
      },
    );
    return () => {
      open = false;
    };
  }, [initialText, read]);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node) openModal(node);
    return () => {
      if (node) closeModal(node);
    };
  }, []);
  const lines = text?.replace(/\n$/, '').split('\n');
  return (
    // A click on the backdrop closes; Escape is the keyboard path, handled by the native dialog.
    <Dialog
      ref={dialog}
      size="lg"
      aria-labelledby="coven-peek-title"
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) closeModal(event.currentTarget);
      }}
    >
      <DialogHeader
        divided
        title={name}
        titleId="coven-peek-title"
        description={meta}
        actions={
          <>
            {text !== undefined && <CopyButton text={text} label={`Copy ${name}`} />}
            {onRemove ? (
              <FamButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (dialog.current) closeModal(dialog.current);
                  onRemove();
                }}
              >
                Remove
              </FamButton>
            ) : null}
          </>
        }
        closeLabel="Close preview"
        onClose={() => dialog.current && closeModal(dialog.current)}
      />
      <DialogBody className={cx(lines && 'coven-peek-body')}>
        {lines ? (
          // The gutter is as wide as the last line's number.
          <ol style={{ '--peek-digits': String(lines.length).length } as CSSProperties}>
            {lines.map((line, index) => (
              // Lines are positional; the file does not change while shown.
              // biome-ignore lint/suspicious/noArrayIndexKey: positional lines
              <li key={index}>{line || ' '}</li>
            ))}
          </ol>
        ) : (
          <output className="coven-peek-status">
            {failed
              ? 'The saved copy isn’t available. Close this preview and attach the original file again in an active chat.'
              : 'Opening the saved copy…'}
          </output>
        )}
      </DialogBody>
    </Dialog>
  );
}

const segments =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

function AttachmentName({ name }: { name: string }) {
  // Similar revisions often differ only just before the extension. Allow
  // the start to shrink first, keeping the original name in the DOM.
  const characters =
    name.length > 12 && segments ? Array.from(segments.segment(name), (part) => part.segment) : [];
  if (characters.length <= 12) return name;
  return (
    <>
      <span className="coven-attachment-prefix">{characters.slice(0, -8).join('')}</span>
      <span>{characters.slice(-8).join('')}</span>
    </>
  );
}
