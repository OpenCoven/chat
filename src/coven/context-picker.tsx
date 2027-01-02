import { type RefObject, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SearchField } from '../design/controls';
import { FamButton, FamIconButton, RowButton } from '../design/familiars-ui';
import { Icon } from '../design/minimal-icons';
import {
  type ContextFamiliar,
  type ContextReference,
  contextReferences,
  insertContextReference,
  matchContextReferences,
} from './context-references';
import { FamiliarAvatar } from './familiar-avatar';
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
  const [openedDraft, setOpenedDraft] = useState<string | null>(null);
  const open = openedDraft === value;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string>();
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
  const activeIndex = matches.findIndex((item) => item.key === active);
  const activeKey = matches[activeIndex]?.key;

  useLayoutEffect(() => {
    if (activeKey && activeIndex >= 0) activeOption.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeKey, activeIndex]);

  useLayoutEffect(() => {
    // Never reuse offsets captured before another action changed the draft.
    if (disabled || (openedDraft !== null && !open)) {
      restoreCaret.current = null;
      setOpenedDraft(null);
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
  }, [open, openedDraft, textareaRef, disabled]);

  function close() {
    setOpenedDraft(null);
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
    setOpenedDraft(null);
  }

  return (
    <div className="chat-context">
      <FamButton
        variant="ghost"
        size="sm"
        className="chat-context-trigger"
        disabled={disabled}
        aria-expanded={open}
        aria-controls={open ? `${id}-panel` : undefined}
        onMouseDown={(event) => {
          // Taking focus would close the picker before the click, which would open it again.
          if (open) event.preventDefault();
        }}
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
          setActive(contextReferences(familiars, familiarId)[0]?.key);
          setOpenedDraft(value);
        }}
      >
        Add context
      </FamButton>
      {open && !disabled ? (
        <section
          ref={panel}
          id={`${id}-panel`}
          className="fr-popover chat-context-panel"
          popover={supportsPopover ? 'auto' : undefined}
          aria-label="Add chat context"
          onBlur={(event) => {
            // Let Tab reach the next control without hiding it behind the picker.
            // A pointer press inside the panel can blur search without a focus target.
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
              setOpenedDraft(null);
            }
          }}
          onToggle={(event) => {
            if (event.newState === 'closed') setOpenedDraft(null);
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
            <strong>Which familiar or project?</strong>
            <FamIconButton
              icon="x"
              size="sm"
              label="Close context picker"
              title="Close"
              onClick={close}
            />
          </div>
          <p id={`${id}-hint`}>
            Adds visible text only. Your recipient and file access stay the same.
          </p>
          <SearchField
            ref={input}
            type="text"
            role="combobox"
            aria-label="Search familiars and workspaces"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${id}-hint`}
            aria-expanded="true"
            aria-controls={`${id}-options`}
            aria-autocomplete="list"
            aria-activedescendant={activeKey ? `${id}-option-${activeIndex}` : undefined}
            placeholder="Search name, ID or path; @ familiars, # projects"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(matchContextReferences(references, event.target.value)[0]?.key);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (
                event.defaultPrevented ||
                event.altKey ||
                event.metaKey ||
                event.shiftKey ||
                event.ctrlKey
              )
                return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const down = event.key === 'ArrowDown';
                const next =
                  activeIndex < 0
                    ? down
                      ? 0
                      : matches.length - 1
                    : (activeIndex + (down ? 1 : -1) + matches.length) % matches.length;
                setActive(matches[next]?.key);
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
            tabIndex={-1}
            aria-label="Known context"
            className="chat-context-options"
          >
            {(['familiar', 'workspace'] as const).map((kind) => (
              <fieldset key={kind} aria-label={kind === 'familiar' ? 'Familiars' : 'Projects'}>
                {matches.some((item) => item.kind === kind) ? (
                  <div className="chat-context-group">
                    {kind === 'familiar' ? 'Familiars' : 'Projects'}
                  </div>
                ) : null}
                <div>
                  {matches.map((reference, index) => {
                    if (reference.kind !== kind) return null;
                    const optionId = `${id}-option-${index}`;
                    const familiar = reference.kind === 'familiar' ? reference.familiar : undefined;
                    const details = familiar
                      ? [
                          { field: 'role', text: familiar.role?.trim() },
                          { field: 'purpose', text: familiar.description?.trim() },
                        ].filter(({ text }) => text)
                      : [];
                    return (
                      <RowButton
                        role="option"
                        tabIndex={-1}
                        id={optionId}
                        key={reference.key}
                        ref={index === activeIndex ? activeOption : undefined}
                        aria-selected={index === activeIndex}
                        aria-label={`${reference.label} ${reference.detail}`}
                        aria-describedby={
                          reference.kind === 'workspace'
                            ? `${optionId}-access`
                            : details.map(({ field }) => `${optionId}-${field}`).join(' ') ||
                              undefined
                        }
                        className="chat-context-option"
                        onClick={() => select(reference)}
                      >
                        <span className="chat-context-marker" aria-hidden="true">
                          {familiar ? (
                            <FamiliarAvatar
                              name={reference.label}
                              emblemUrl={familiar.emblemUrl}
                              avatarUrl={familiar.avatarUrl}
                              size={32}
                            />
                          ) : (
                            <Icon name="folder-open" size={16} />
                          )}
                        </span>
                        <span className="chat-context-copy">
                          <span className="chat-context-name">
                            <strong>{reference.label}</strong>
                            <small id={familiar ? undefined : `${optionId}-access`}>
                              {familiar ? reference.detail : reference.source}
                            </small>
                          </span>
                          {familiar ? (
                            details.map(({ field, text }) => (
                              <small key={field} id={`${optionId}-${field}`} data-detail={field}>
                                {text}
                              </small>
                            ))
                          ) : (
                            <small>{reference.detail}</small>
                          )}
                        </span>
                      </RowButton>
                    );
                  })}
                </div>
              </fieldset>
            ))}
            {!matches.length ? (
              <output>No known context matches. Try a familiar name, ID or project path.</output>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
