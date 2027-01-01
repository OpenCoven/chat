import { type RefObject, useLayoutEffect, useRef } from 'react';
import { FamButton } from '../../design/familiars-ui';
import { Icon } from '../../design/minimal-icons';

/** Why the list has nobody in it, which decides what it says and offers. */
export type EmptyReason = 'connecting' | 'disconnected' | 'search' | 'archived' | 'none';

export function emptyReason({
  connected,
  loading,
  searching,
  archived,
}: Readonly<{
  connected: boolean;
  loading: boolean;
  searching: boolean;
  archived: boolean;
}>): EmptyReason {
  // Chat hasn't heard from Coven yet, which is not the same as hearing nothing.
  if (!connected) return loading ? 'connecting' : 'disconnected';
  if (searching) return 'search';
  return archived ? 'archived' : 'none';
}

const EMPTY_TEXT: Readonly<Record<EmptyReason, string>> = {
  connecting: 'Looking for your familiars…',
  disconnected: 'Connect to your local Coven CLI to see your familiars.',
  search: 'No matching familiars.',
  archived: 'No archived familiars.',
  none: 'No active familiars. Create one in Coven, then choose Check for familiars.',
};

/** The list with nobody in it: why, and the one control that changes that. */
export function SidebarEmpty({
  reason,
  searching,
  canRefresh,
  refreshBlocked,
  onClearSearch,
  onRefresh,
  tookFocus,
}: Readonly<{
  reason: EmptyReason;
  /** A search in play is cleared first, whatever else is wrong. */
  searching: boolean;
  /** False while the conversation shows a setup step with its own Check again. */
  canRefresh: boolean;
  refreshBlocked: boolean;
  onClearSearch: () => void;
  onRefresh: () => void;
  /** Set as the message goes, when the reader's focus was on its button. */
  tookFocus?: RefObject<boolean>;
}>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const message = ref.current;
    return () => {
      if (tookFocus) tookFocus.current = Boolean(message?.contains(document.activeElement));
    };
  }, [tookFocus]);
  const connected = reason !== 'connecting' && reason !== 'disconnected';
  return (
    <div className="fr-sidebar-empty" ref={ref}>
      <span className="fr-empty-glyph">
        <Icon name="chats-circle" size={16} />
      </span>
      <span className="fr-empty-text">{EMPTY_TEXT[reason]}</span>
      {searching ? (
        <FamButton size="sm" onClick={onClearSearch}>
          Clear search
        </FamButton>
      ) : reason !== 'archived' && canRefresh ? (
        // The copy says to refresh; the control to do it is right here. Disabled
        // outright it would lose the reader's focus for as long as Coven takes.
        <FamButton
          size="sm"
          aria-disabled={refreshBlocked || undefined}
          onClick={refreshBlocked ? undefined : onRefresh}
        >
          {connected ? 'Check for familiars' : 'Check again'}
        </FamButton>
      ) : null}
    </div>
  );
}
