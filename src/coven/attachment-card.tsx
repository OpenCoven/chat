import { type CSSProperties, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog, DialogFooter, DialogHeader } from '../design/dialog';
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

const PAGE_SIZE = 500;

function previewLines(text: string) {
  if (!text) return [];
  const lines = text.split(/\r\n|[\r\n]/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** "84 lines": what a reader opening the file is in for. */
export function lineCount(text: string): string {
  const lines = previewLines(text).length;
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
  const meta = useMemo(
    () =>
      text === undefined
        ? formatAttachmentSize(size)
        : `${formatAttachmentSize(size)} · ${lineCount(text)}`,
    [size, text],
  );
  const metaId = useId();
  return (
    <span className="fr-card coven-attachment-card" data-preview={true}>
      <RowButton
        ref={opener}
        className="coven-attachment-face"
        aria-label={`Preview ${name}`}
        aria-describedby={metaId}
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
          <span id={metaId} className="coven-attachment-meta">
            {meta}
          </span>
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
  const titleId = useId();
  const descriptionId = useId();
  const [text, setText] = useState(initialText);
  const [request, setRequest] = useState(() => ({ read }));
  const [failed, setFailed] = useState(initialText === undefined && !read);
  useEffect(() => {
    const load = request.read;
    if (initialText !== undefined || !load) return;
    let open = true;
    Promise.resolve()
      .then(() => (open ? load() : undefined))
      .then(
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
  }, [initialText, request]);
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node) openModal(node);
    return () => {
      if (node) closeModal(node);
    };
  }, []);
  const lines = useMemo(() => (text === undefined ? undefined : previewLines(text)), [text]);
  const body = useRef<HTMLElement>(null);
  const [offset, setOffset] = useState(0);
  const total = lines?.length ?? 0;
  const end = Math.min(total, offset + PAGE_SIZE);
  function changePage(start: number) {
    setOffset(start);
    if (body.current) {
      body.current.scrollTop = 0;
      body.current.focus({ preventScroll: true });
    }
  }
  return (
    // A click on the backdrop closes; Escape is the keyboard path, handled by the native dialog.
    <Dialog
      ref={dialog}
      size="lg"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the dialog itself.
        if (event.target === event.currentTarget) closeModal(event.currentTarget);
      }}
    >
      <DialogHeader
        divided
        title={name}
        titleId={titleId}
        descriptionId={descriptionId}
        description={
          initialText === undefined && text !== undefined ? `${meta} · ${lineCount(text)}` : meta
        }
        actions={
          <>
            {text && <CopyButton text={text} label={`Copy ${name}`} />}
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
        closeRef={closeButton}
        onClose={() => dialog.current && closeModal(dialog.current)}
      />
      <section
        ref={body}
        aria-label="File contents"
        className={cx('fr-dialog-body', lines && 'coven-peek-body')}
        tabIndex={total ? 0 : undefined}
      >
        {lines?.length === 0 ? (
          <output className="coven-peek-status">This file is empty.</output>
        ) : lines ? (
          // The gutter is as wide as the last line's number.
          <ol
            start={offset + 1}
            style={
              { '--peek-start': offset, '--peek-digits': String(total).length } as CSSProperties
            }
          >
            {lines.slice(offset, end).map((line, index) => (
              // Lines are positional; the file does not change while shown.
              // biome-ignore lint/suspicious/noArrayIndexKey: positional lines
              <li key={index}>{line || ' '}</li>
            ))}
          </ol>
        ) : (
          <>
            <output className="coven-peek-status">
              {failed
                ? 'The saved copy isn’t available. Close this preview and attach the original file again in an active chat.'
                : 'Opening the saved copy…'}
            </output>
            {failed && read && (
              <FamButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  closeButton.current?.focus({ preventScroll: true });
                  setFailed(false);
                  setRequest({ read });
                }}
              >
                Retry preview
              </FamButton>
            )}
          </>
        )}
      </section>
      {total > PAGE_SIZE && (
        <DialogFooter
          divided
          note={
            <output>
              Lines {offset + 1}–{end} of {total}
            </output>
          }
        >
          <FamButton
            variant="ghost"
            size="sm"
            disabled={offset === 0}
            onClick={() => changePage(offset - PAGE_SIZE)}
          >
            Previous
          </FamButton>
          <FamButton
            variant="ghost"
            size="sm"
            disabled={end === total}
            onClick={() => changePage(end)}
          >
            Next
          </FamButton>
        </DialogFooter>
      )}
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
