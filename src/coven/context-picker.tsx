import { type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ContextFamiliar,
  type ContextReference,
  contextReferences,
  insertContextReference,
  matchContextReferences,
} from './context-references';
import { FamiliarPortrait } from './familiar-portrait';
import './context-picker.css';

const supportsPopover =
  typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;

export type ContextPickerProps = Readonly<{
  familiars: readonly ContextFamiliar[];
  familiarId: string;
  value: string;
  onValueChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
}>;

export function ContextPicker({
  familiars,
  familiarId,
  value,
  onValueChange,
  textareaRef,
  disabled = false,
}: ContextPickerProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [keyboardActive, setKeyboardActive] = useState(false);
  const selection = useRef({ start: 0, end: 0 });
  const restoreCaret = useRef<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const references = useMemo(
    () => (open && !disabled ? contextReferences(familiars, familiarId) : []),
    [open, disabled, familiars, familiarId],
  );
  const matches = useMemo(
    () => (open && !disabled ? matchContextReferences(references, query) : []),
    [open, disabled, references, query],
  );
  const activeIndex = Math.min(active, Math.max(0, matches.length - 1));

  useLayoutEffect(() => {
    if (open) activeOption.current?.scrollIntoView?.({ block: 'nearest' });
  });

  useLayoutEffect(() => {
    if (disabled) {
      setOpen(false);
      return;
    }
    if (open) {
      panel.current?.showPopover?.();
      input.current?.focus();
    }
    if (!open && restoreCaret.current !== null) {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(restoreCaret.current, restoreCaret.current);
      restoreCaret.current = null;
    }
  }, [open, textareaRef, disabled]);

  function close() {
    setOpen(false);
    textareaRef.current?.focus();
    textareaRef.current?.setSelectionRange(selection.current.start, selection.current.end);
  }

  function select(reference: ContextReference) {
    const inserted = insertContextReference(
      value,
      selection.current.start,
      selection.current.end,
      reference,
    );
    restoreCaret.current = inserted.caret;
    onValueChange(inserted.value);
    setOpen(false);
  }

  return (
    <div className="chat-context">
      <button
        type="button"
        className="chat-context-trigger"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          const field = textareaRef.current;
          selection.current = {
            start: field?.selectionStart ?? value.length,
            end: field?.selectionEnd ?? value.length,
          };
          setQuery('');
          setActive(0);
          setKeyboardActive(false);
          setOpen(true);
        }}
      >
        Add context
      </button>
      {open && !disabled ? (
        <section
          ref={panel}
          id={`${id}-panel`}
          className="chat-context-panel"
          popover={supportsPopover ? 'auto' : undefined}
          aria-label="Add chat context"
          onToggle={(event) => {
            if (event.newState === 'closed') setOpen(false);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          <div className="chat-context-heading">
            <strong>Which familiar or workspace?</strong>
            <button type="button" onClick={close} aria-label="Close context picker">
              Close
            </button>
          </div>
          <p id={`${id}-hint`}>
            Adds visible text only. Your recipient and file access stay the same.
          </p>
          <input
            ref={input}
            role="combobox"
            aria-label="Search familiars and workspaces"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${id}-hint`}
            aria-expanded="true"
            aria-controls={`${id}-options`}
            aria-autocomplete="list"
            aria-activedescendant={matches.length ? `${id}-option-${activeIndex}` : undefined}
            placeholder="Search name, ID or path; @ familiars, # workspaces"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
              setKeyboardActive(true);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setKeyboardActive(true);
                setActive(
                  matches.length
                    ? (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) %
                        matches.length
                    : 0,
                );
              } else if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                const reference = matches[activeIndex];
                if (reference) select(reference);
              }
            }}
          />
          <div
            id={`${id}-options`}
            role="listbox"
            aria-label="Known context"
            className="chat-context-options"
          >
            {(['familiar', 'workspace'] as const).map((kind) => (
              <fieldset key={kind} aria-label={kind === 'familiar' ? 'Familiars' : 'Workspaces'}>
                {matches.some((item) => item.kind === kind) ? (
                  <div className="chat-context-group">
                    {kind === 'familiar' ? 'Familiars' : 'Workspaces'}
                  </div>
                ) : null}
                <div className={kind === 'familiar' ? 'chat-context-familiar-grid' : undefined}>
                  {matches.map((reference, index) => {
                    if (reference.kind !== kind) return null;
                    const optionId = `${id}-option-${index}`;
                    const familiar = reference.kind === 'familiar' ? reference.familiar : undefined;
                    const details = familiar
                      ? [
                          { field: 'role', text: familiar.role?.trim() },
                          { field: 'purpose', text: familiar.description?.trim() },
                          { field: 'identity', text: familiar.id },
                          { field: 'workspace', text: familiar.workspace },
                        ].filter(({ text }) => text)
                      : [];
                    return (
                      <button
                        type="button"
                        role="option"
                        id={optionId}
                        key={reference.key}
                        ref={index === activeIndex ? activeOption : undefined}
                        aria-selected={index === activeIndex}
                        aria-label={`${reference.label} ${reference.detail}`}
                        aria-describedby={
                          details
                            .filter(({ field }) => field !== 'identity')
                            .map(({ field }) => `${optionId}-${field}`)
                            .join(' ') || undefined
                        }
                        data-keyboard-active={
                          (keyboardActive && index === activeIndex) || undefined
                        }
                        className={familiar ? 'chat-context-familiar' : 'chat-context-option'}
                        onClick={() => select(reference)}
                      >
                        {familiar ? (
                          <FamiliarPortrait name={reference.label} avatarUrl={familiar.avatarUrl}>
                            <span className="familiar-portrait-panel">
                              {details.map(({ field, text }) => (
                                <span
                                  key={field}
                                  id={`${optionId}-${field}`}
                                  data-detail={field}
                                  title={text}
                                >
                                  <bdi dir={field === 'workspace' ? 'ltr' : undefined}>{text}</bdi>
                                </span>
                              ))}
                            </span>
                          </FamiliarPortrait>
                        ) : (
                          <>
                            <span>{reference.label}</span>
                            <small>{reference.detail}</small>
                            <small>{reference.source}</small>
                          </>
                        )}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ))}
            {!matches.length ? (
              <output>No known context matches. Try a familiar name, ID or workspace path.</output>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
