import type { RefObject } from 'react';
import { SearchField } from '../../design/controls';
import { FamIconButton } from '../../design/familiars-ui';
import { SEARCH_HINT, SEARCH_SHORTCUT } from '../rail-shortcuts';
import { isModified } from './use-row-focus';

/** The field that narrows the list, and the count of who is left. */
export function SidebarSearch({
  ref,
  query,
  count,
  onQueryChange,
  onEnterList,
  onChooseFirst,
}: Readonly<{
  ref: RefObject<HTMLInputElement | null>;
  query: string;
  /** How many familiars match. */
  count: number;
  onQueryChange: (query: string) => void;
  /** Arrow Down leaves the field for the first row. */
  onEnterList: () => void;
  /** Enter takes the first match. Absent when there is none, or when nothing may be chosen. */
  onChooseFirst: (() => void) | undefined;
}>) {
  const searching = Boolean(query.trim());
  return (
    <>
      <SearchField
        className="coven-agent-search"
        ref={ref}
        aria-label="Search familiars"
        aria-keyshortcuts={SEARCH_SHORTCUT}
        title={SEARCH_HINT}
        placeholder="Search"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          const plain = !isModified(event);
          if (event.key === 'ArrowDown' && plain) {
            event.preventDefault();
            onEnterList();
          } else if (event.key === 'Enter' && plain) {
            if (!onChooseFirst) return;
            event.preventDefault();
            onChooseFirst();
          } else if (event.key === 'Escape' && query) {
            event.preventDefault();
            onQueryChange('');
          }
        }}
        trailing={
          query ? (
            <FamIconButton
              icon="x"
              size="xs"
              label="Clear familiar search"
              onClick={() => {
                onQueryChange('');
                ref.current?.focus();
              }}
            />
          ) : null
        }
      />
      <output
        className={searching && count ? 'coven-search-results' : 'coven-sr-only'}
        aria-label="Familiar search results"
        aria-live="polite"
        aria-atomic="true"
      >
        {searching ? `${count} ${count === 1 ? 'familiar' : 'familiars'}` : ''}
      </output>
    </>
  );
}
