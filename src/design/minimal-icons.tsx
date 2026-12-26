import {
  ArrowClockwise,
  ArrowsOut,
  ArrowUp,
  Brain,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatsCircle,
  Check,
  CheckCircle,
  Copy,
  FileText,
  FolderOpen,
  Funnel,
  IdentificationCard,
  Info,
  MagnifyingGlass,
  Monitor,
  Paperclip,
  type Icon as PhosphorIcon,
  Plus,
  PushPin,
  SidebarSimple,
  SlidersHorizontal,
  StopCircle,
  TerminalWindow,
  WarningCircle,
  X,
} from '@phosphor-icons/react';

/**
 * The app's icon set: the official Phosphor kit, light weight.
 *
 * On 2026-12-07 the user chose a standard, professional icon kit over the
 * hand-drawn glyphs this file used to carry, which supersedes the earlier
 * choice to ship no icon dependency. Names stay Phosphor's own kebab-case
 * (`sliders-horizontal`, `caret-right`), so call sites and the design read the same.
 *
 * Icons are imported by name so the bundler keeps only the ones listed here.
 * Every icon is decorative: each control carrying one also carries text or an
 * `aria-label`, so the glyph is `aria-hidden` and announces nothing twice.
 * `data-icon` names the glyph for tests and styling.
 */

export type IconName =
  | 'arrow-clockwise'
  | 'arrows-out'
  | 'arrow-up'
  | 'brain'
  | 'caret-left'
  | 'caret-down'
  | 'caret-right'
  | 'caret-up'
  | 'chats-circle'
  | 'check'
  | 'check-circle-fill'
  | 'copy'
  | 'file-text'
  | 'folder-open'
  | 'funnel'
  | 'identification-card'
  | 'info'
  | 'magnifying-glass'
  | 'monitor'
  | 'paperclip'
  | 'plus'
  | 'push-pin'
  | 'sidebar-simple'
  | 'sliders-horizontal'
  | 'stop-circle'
  | 'terminal-window'
  | 'warning-circle-fill'
  | 'x';

/** Filled names are solid shapes (a mark knocked out of a disc, bold dots). */
const FILLED = new Set<IconName>(['check-circle-fill', 'warning-circle-fill']);

const COMPONENTS: Record<IconName, PhosphorIcon> = {
  'arrow-clockwise': ArrowClockwise,
  'arrows-out': ArrowsOut,
  'arrow-up': ArrowUp,
  brain: Brain,
  'caret-left': CaretLeft,
  'caret-down': CaretDown,
  'caret-right': CaretRight,
  'caret-up': CaretUp,
  'chats-circle': ChatsCircle,
  check: Check,
  'check-circle-fill': CheckCircle,
  copy: Copy,
  'file-text': FileText,
  'folder-open': FolderOpen,
  funnel: Funnel,
  'identification-card': IdentificationCard,
  info: Info,
  'magnifying-glass': MagnifyingGlass,
  monitor: Monitor,
  paperclip: Paperclip,
  plus: Plus,
  'push-pin': PushPin,
  'sidebar-simple': SidebarSimple,
  'sliders-horizontal': SlidersHorizontal,
  'stop-circle': StopCircle,
  'terminal-window': TerminalWindow,
  'warning-circle-fill': WarningCircle,
  x: X,
};

/** Every name the set draws, for tests that walk the whole set. */
export const ICON_NAMES = Object.keys(COMPONENTS) as IconName[];

type IconProps = Readonly<{
  name: IconName;
  /** Rendered edge length in pixels, matching the design's per-use sizes. */
  size: number;
}>;

export function Icon({ name, size }: IconProps) {
  const Glyph = COMPONENTS[name];

  return (
    <Glyph
      className="mm-icon"
      size={size}
      weight={FILLED.has(name) ? 'fill' : 'light'}
      aria-hidden="true"
      focusable="false"
      data-icon={name}
    />
  );
}
