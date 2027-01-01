import { FamIconButton } from '../design/familiars-ui';
import { SETTINGS_HINT, SETTINGS_SHORTCUT } from './rail-shortcuts';

/**
 * Opens Settings. While an update is ready it wears a dot and opens About,
 * where the update is (#356).
 */
export function SettingsButton({
  label,
  size,
  className,
  updateOffered,
  onOpen,
}: Readonly<{
  label: string;
  size?: 'sm';
  className?: string;
  updateOffered: boolean;
  onOpen: (section: 'about' | 'general', opener: HTMLElement) => void;
}>) {
  const classes = [className, updateOffered && 'coven-settings-button--update'].filter(Boolean);
  return (
    <FamIconButton
      icon="sliders-horizontal"
      {...(size ? { size } : {})}
      label={updateOffered ? `${label}, update available` : label}
      title={SETTINGS_HINT}
      aria-keyshortcuts={SETTINGS_SHORTCUT}
      aria-haspopup="dialog"
      {...(classes.length ? { className: classes.join(' ') } : {})}
      onClick={(event) => onOpen(updateOffered ? 'about' : 'general', event.currentTarget)}
    />
  );
}
