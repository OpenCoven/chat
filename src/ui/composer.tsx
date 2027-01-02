import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useId } from 'react';

import { RowButton } from '../design/familiars-ui';
import { Icon } from '../design/minimal-icons';
import { AttachmentChip, type AttachmentState } from './attachment-chip';
import { Button } from './button';
import type { CompletionCommand } from './completion-palette';
import { SendControl } from './send-control';
import { Textarea, type TextareaProps } from './textarea';
import { cn, type Density } from './utils';

/**
 * Vendored from OpenCoven/ui (`blocks/composer.tsx`), adapted for a chat.
 *
 * Upstream's contract is kept: a controlled draft, attachments with a remove
 * callback, `onSend`, and a `running`/`onStop` pair that swaps the send
 * control for a stop without moving anything. What a chat adds:
 *
 * - a visible label naming who is addressed ("Message Astra");
 * - the keyboard model upstream omits — Enter sends, Shift+Enter breaks a
 *   line, ⌘/Ctrl+Enter also sends — with `onKeyDown` running first so the
 *   host can claim keys for its own menus;
 * - a `warning` slot for the moment a draft crosses a boundary;
 * - a `children` slot above the field for the host's inline `/` and `@` menus;
 * - the options caret opening the command palette;
 * - `stopOnEscape`: while a run is in flight, Escape in the field stops it, and
 *   the Stop control shows the key ("esc · stop");
 * - a `tools` slot in the toolbar for the host's own controls, after attach;
 * - a `meta` slot under the toolbar, past a hairline, for what the host knows
 *   about where the message goes.
 *
 * The field comes first and the controls follow it, in reading and tab order:
 * field, attachments, toolbar (attach, tools, then Send or Stop), details.
 *
 * Modes and the model readout are dropped: here the ward, not a mode, decides
 * what a familiar may do.
 */
export type ComposerAttachment = Readonly<{
  id: string;
  name: string;
  meta?: string;
  state?: AttachmentState;
  progress?: number;
}>;

export type ComposerWarning = Readonly<{
  label: string;
  title?: string;
  onClick?: () => void;
}>;

export type ComposerTextareaProps = Pick<
  TextareaProps,
  | 'onSelect'
  | 'onFocus'
  | 'onBlur'
  | 'onCompositionStart'
  | 'onCompositionEnd'
  | 'aria-controls'
  | 'aria-expanded'
  | 'aria-autocomplete'
  | 'aria-activedescendant'
>;

export type ComposerProps = Readonly<{
  value: string;
  onValueChange: (value: string) => void;
  attachments?: readonly ComposerAttachment[];
  onRemoveAttachment?: (id: string) => void;
  /** Draws one attachment in place of the default chip; the host owns its remove control. */
  renderAttachment?: (attachment: ComposerAttachment, onRemove?: () => void) => ReactNode;
  onSend?: () => void;
  allowAttachmentOnly?: boolean;
  running?: boolean;
  /** Let the reader edit while submission is temporarily unavailable. */
  sendBlocked?: 'checking' | 'files' | undefined;
  onStop?: () => void;
  /** Stop was asked for. The control waits; the draft stays editable. */
  stopping?: boolean;
  density?: Density;
  className?: string;
  /** Who the draft is addressed to; shown as the field's label. */
  label?: string;
  placeholder?: string;
  textareaRef?: Ref<HTMLTextAreaElement>;
  textareaProps?: ComposerTextareaProps;
  /** Runs before the composer's own key handling; call `preventDefault` to claim a key. */
  onKeyDown?: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onAttach?: () => void;
  /** Files can't be added right now. The control keeps its place, greyed out. */
  attachDisabled?: boolean;
  attachmentIcon?: 'paperclip' | 'plus';
  /** Opens the host's inline command menu (the same list the caret offers). */
  onOpenCommands?: () => void;
  commands?: readonly CompletionCommand[];
  onSelectCommand?: (command: CompletionCommand) => void;
  warning?: ComposerWarning | null;
  minRows?: number;
  maxRows?: number;
  children?: ReactNode;
  /** The host's controls, drawn in the toolbar after attach and commands. */
  tools?: ReactNode;
  /** A details row under the toolbar, separated by a hairline. */
  meta?: ReactNode;
  /** The details row's accessible name. */
  metaLabel?: string;
  /**
   * Turns off the field and every control that edits or sends the message. The
   * details row stays usable: it describes the chat and opens settings, which
   * a person may need while the message can't be edited.
   */
  disabled?: boolean | undefined;
  /** Escape in the field stops a run in flight; the Stop control names the key. */
  stopOnEscape?: boolean;
  /** Draws Send as its arrow alone; its name stays "Send". */
  sendIcon?: boolean;
}>;

const ESCAPE_SHORTCUT = { keys: 'Escape', label: 'esc' } as const;

export function Composer({
  value,
  onValueChange,
  attachments = [],
  onRemoveAttachment,
  renderAttachment,
  onSend,
  allowAttachmentOnly = false,
  running = false,
  sendBlocked,
  onStop,
  stopping = false,
  density = 'default',
  className,
  label = 'Message',
  placeholder = 'Type a message, or / for commands.',
  textareaRef,
  textareaProps,
  onKeyDown,
  onAttach,
  attachDisabled = false,
  attachmentIcon = 'paperclip',
  onOpenCommands,
  commands,
  onSelectCommand,
  warning,
  minRows = 2,
  maxRows = 8,
  children,
  tools,
  meta,
  metaLabel = 'Details',
  disabled = false,
  stopOnEscape = false,
  sendIcon = false,
}: ComposerProps) {
  const id = useId();
  const fieldId = `composer-${id}`;
  const ready =
    !sendBlocked && (value.trim().length > 0 || (allowAttachmentOnly && attachments.length > 0));

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (disabled) return;
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === 'Escape' && stopOnEscape && running && onStop) {
      if (event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      // A held key that closed something else isn't a request to stop.
      if (!event.repeat && !stopping) onStop();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (running) {
        return;
      }
      // A held key that started on another control isn't a request to send.
      if (ready && !event.repeat) {
        onSend?.();
      }
    }
  }

  return (
    <section
      data-slot="composer"
      data-density={density}
      data-tone={warning ? 'warning' : 'default'}
      data-running={running || undefined}
      aria-label="Message composer"
      className={cn('oc-composer', className)}
    >
      {children}
      <label htmlFor={fieldId} className="oc-composer-label">
        {label}
      </label>
      <Textarea
        {...textareaProps}
        // Browser autofill would keep what is typed here (#546).
        autoComplete="off"
        id={fieldId}
        ref={textareaRef}
        value={value}
        density={density}
        minRows={minRows}
        maxRows={maxRows}
        placeholder={placeholder}
        aria-label={label}
        disabled={disabled}
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={handleKeyDown}
        className="oc-composer-field"
      />
      {attachments.length > 0 ? (
        <ul className="oc-composer-attachments" aria-label="Attachments">
          {attachments.map((attachment) => {
            const remove =
              onRemoveAttachment && !disabled
                ? () => {
                    // Both the card and its preview disappear when the file goes.
                    // Return to this draft before unmounting the focused control.
                    document.getElementById(fieldId)?.focus();
                    onRemoveAttachment(attachment.id);
                  }
                : undefined;
            return (
              <li key={attachment.id}>
                {renderAttachment ? (
                  renderAttachment(attachment, remove)
                ) : (
                  <AttachmentChip
                    name={attachment.name}
                    meta={attachment.meta}
                    state={attachment.state}
                    progress={attachment.progress}
                    onRemove={remove}
                  />
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="oc-composer-toolbar">
        <div className="oc-composer-bar">
          {onAttach ? (
            <Button
              type="button"
              variant="ghost"
              density="compact"
              size="icon"
              aria-label="Attach file"
              title="Attach"
              disabled={disabled || attachDisabled}
              onClick={onAttach}
            >
              <Icon name={attachmentIcon} size={15} />
            </Button>
          ) : null}
          {onOpenCommands ? (
            <Button
              type="button"
              variant="ghost"
              density="compact"
              size="icon"
              aria-label="Commands"
              title="Commands  /"
              disabled={disabled}
              onClick={onOpenCommands}
            >
              <Icon name="terminal-window" size={15} />
            </Button>
          ) : null}
          {tools}
        </div>
        <span className="oc-composer-spacer" />
        {warning ? (
          <RowButton
            className="oc-composer-warning"
            title={warning.title}
            disabled={disabled}
            onClick={warning.onClick}
          >
            <span className="oc-composer-warning-dot" aria-hidden="true" />
            {warning.label}
          </RowButton>
        ) : null}
        <div className="oc-composer-footer">
          <span className="oc-composer-hint">
            <kbd className="oc-kbd">⏎</kbd> send · <kbd className="oc-kbd">⇧⏎</kbd> newline
          </span>
          <SendControl
            running={running}
            density={density}
            disabled={disabled || (running ? stopping : !ready)}
            onSend={onSend}
            onStop={onStop}
            options={commands}
            onSelectOption={onSelectCommand}
            iconOnly={sendIcon}
            sendLabel={
              sendBlocked === 'checking' ? 'Send unavailable while checking saved chat' : undefined
            }
            stopShortcut={
              stopOnEscape && !disabled && !stopping && onStop ? ESCAPE_SHORTCUT : undefined
            }
          />
        </div>
      </div>
      {meta ? (
        // biome-ignore lint/a11y/useSemanticElements: a labelled group of facts, not a form fieldset.
        <div role="group" aria-label={metaLabel} className="oc-composer-meta">
          {meta}
        </div>
      ) : null}
    </section>
  );
}
