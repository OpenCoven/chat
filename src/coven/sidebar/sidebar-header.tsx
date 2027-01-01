import { FamIconButton, RowButton } from '../../design/familiars-ui';
import { Icon } from '../../design/minimal-icons';
import {
  LEFT_RAIL_HINT,
  LEFT_RAIL_SHORTCUT,
  SETTINGS_HINT,
  SETTINGS_SHORTCUT,
} from '../rail-shortcuts';
import { finishedRuns } from './row-state';

/** The list's title, which is also the control that pins or hides it, and Settings. */
export function SidebarHeader({
  drawer,
  open,
  pendingRuns,
  updateOffered,
  onOpenChange,
  onOpenSettings,
}: Readonly<{
  /** In a compact window the list is a drawer; elsewhere it folds to its avatars. */
  drawer: boolean;
  /** The drawer is out, or the list is pinned open. */
  open: boolean;
  pendingRuns: number;
  updateOffered: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenSettings: (section: 'about' | 'general', opener: HTMLElement) => void;
}>) {
  return (
    <div className="coven-sidebar-heading">
      {drawer ? (
        <RowButton
          className="fr-rail-toggle"
          aria-label="Hide familiars"
          aria-keyshortcuts={LEFT_RAIL_SHORTCUT}
          title={LEFT_RAIL_HINT}
          onClick={() => onOpenChange(false)}
        >
          <span className="fr-rail-toggle-label">Familiars</span>
          <Icon name="sidebar-simple" size={15} />
        </RowButton>
      ) : (
        // Off the compact tier the list folds to its avatars and its
        // names reveal on hover or focus; this pins them open, pushing
        // the panels over instead of covering them.
        <RowButton
          className="fr-rail-toggle coven-rail-pin"
          aria-label={`${open ? 'Unpin' : 'Pin'} familiars${finishedRuns(pendingRuns)}`}
          aria-pressed={open}
          aria-keyshortcuts={LEFT_RAIL_SHORTCUT}
          title={LEFT_RAIL_HINT}
          data-opens="sidebar"
          onClick={() => onOpenChange(!open)}
        >
          <span className="coven-rail-pin-icon">
            <Icon name="sidebar-simple" size={17} />
            {pendingRuns ? <span className="coven-rail-pin-dot" aria-hidden="true" /> : null}
          </span>
          <span className="fr-rail-toggle-label">Familiars</span>
          <span className="coven-rail-pin-state" aria-hidden="true">
            <Icon name="push-pin" size={14} />
          </span>
        </RowButton>
      )}
      <FamIconButton
        icon="sliders-horizontal"
        size="sm"
        label={updateOffered ? 'Settings, update available' : 'Settings'}
        title={SETTINGS_HINT}
        aria-keyshortcuts={SETTINGS_SHORTCUT}
        aria-haspopup="dialog"
        className={
          updateOffered
            ? 'coven-sidebar-settings coven-sidebar-settings--update'
            : 'coven-sidebar-settings'
        }
        onClick={(event) =>
          onOpenSettings(updateOffered ? 'about' : 'general', event.currentTarget)
        }
      />
    </div>
  );
}
