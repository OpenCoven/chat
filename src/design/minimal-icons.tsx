import {
  Archive,
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowFatUp,
  ArrowsOut,
  ArrowUp,
  Books,
  Brain,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  CaretUpDown,
  Cat,
  ChatsCircle,
  Check,
  CheckCircle,
  ClockCounterClockwise,
  Copy,
  DotsThree,
  Envelope,
  FileText,
  Flask,
  FolderOpen,
  GearSix,
  GitBranch,
  Globe,
  Hand,
  Heartbeat,
  Hourglass,
  Image,
  Info,
  ListChecks,
  MagnifyingGlass,
  Microphone,
  Monitor,
  PaintBrush,
  Paperclip,
  PaperPlaneRight,
  PaperPlaneTilt,
  PencilSimple,
  type Icon as PhosphorIcon,
  Play,
  Plus,
  SealCheck,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  SquaresFour,
  StopCircle,
  TerminalWindow,
  Timer,
  WarningCircle,
  Waveform,
  Wrench,
  X,
} from '@phosphor-icons/react';

/**
 * The app's icon set: the official Phosphor kit, light weight.
 *
 * On 2026-12-07 the user chose a standard, professional icon kit over the
 * hand-drawn glyphs this file used to carry, which supersedes the earlier
 * choice to ship no icon dependency. Names stay Phosphor's own kebab-case
 * (`gear-six`, `waveform`), so call sites and the design read the same.
 *
 * Icons are imported by name so the bundler keeps only the ones listed here.
 * Every icon is decorative: each control carrying one also carries text or an
 * `aria-label`, so the glyph is `aria-hidden` and announces nothing twice.
 * `data-icon` names the glyph for tests and styling.
 */

export type IconName =
  | 'archive'
  | 'arrow-clockwise'
  | 'arrow-counter-clockwise'
  | 'arrows-out'
  | 'arrow-up'
  | 'arrow-up-bold'
  | 'books'
  | 'brain'
  | 'caret-left'
  | 'caret-down'
  | 'caret-right'
  | 'caret-up'
  | 'caret-up-down'
  | 'cat'
  | 'chats-circle'
  | 'check'
  | 'check-circle-fill'
  | 'clock-counter-clockwise'
  | 'copy'
  | 'dots-three'
  | 'envelope'
  | 'file-text'
  | 'flask'
  | 'folder-open'
  | 'gear-six'
  | 'git-branch'
  | 'globe'
  | 'hand'
  | 'heartbeat'
  | 'hourglass'
  | 'image'
  | 'info'
  | 'list-checks'
  | 'magnifying-glass'
  | 'microphone'
  | 'monitor'
  | 'paint-brush'
  | 'paper-plane-right'
  | 'paper-plane-tilt'
  | 'paperclip'
  | 'pencil-simple'
  | 'play'
  | 'plus'
  | 'seal-check'
  | 'sidebar-simple'
  | 'sliders-horizontal'
  | 'sparkle'
  | 'stop-circle'
  | 'squares-four'
  | 'terminal-window'
  | 'timer'
  | 'warning-circle-fill'
  | 'waveform'
  | 'wrench'
  | 'x';

/** Filled names are solid shapes (a mark knocked out of a disc, bold dots). */
const FILLED = new Set<IconName>([
  'arrow-up-bold',
  'check-circle-fill',
  'dots-three',
  'warning-circle-fill',
]);

const COMPONENTS: Record<IconName, PhosphorIcon> = {
  archive: Archive,
  'arrow-clockwise': ArrowClockwise,
  'arrow-counter-clockwise': ArrowCounterClockwise,
  'arrows-out': ArrowsOut,
  'arrow-up': ArrowUp,
  'arrow-up-bold': ArrowFatUp,
  books: Books,
  brain: Brain,
  'caret-left': CaretLeft,
  'caret-down': CaretDown,
  'caret-right': CaretRight,
  'caret-up': CaretUp,
  'caret-up-down': CaretUpDown,
  cat: Cat,
  'chats-circle': ChatsCircle,
  check: Check,
  'check-circle-fill': CheckCircle,
  'clock-counter-clockwise': ClockCounterClockwise,
  copy: Copy,
  'dots-three': DotsThree,
  envelope: Envelope,
  'file-text': FileText,
  flask: Flask,
  'folder-open': FolderOpen,
  'gear-six': GearSix,
  'git-branch': GitBranch,
  globe: Globe,
  hand: Hand,
  heartbeat: Heartbeat,
  hourglass: Hourglass,
  image: Image,
  info: Info,
  'list-checks': ListChecks,
  'magnifying-glass': MagnifyingGlass,
  microphone: Microphone,
  monitor: Monitor,
  'paint-brush': PaintBrush,
  'paper-plane-right': PaperPlaneRight,
  'paper-plane-tilt': PaperPlaneTilt,
  paperclip: Paperclip,
  'pencil-simple': PencilSimple,
  play: Play,
  plus: Plus,
  'seal-check': SealCheck,
  'sidebar-simple': SidebarSimple,
  'sliders-horizontal': SlidersHorizontal,
  sparkle: Sparkle,
  'stop-circle': StopCircle,
  'squares-four': SquaresFour,
  'terminal-window': TerminalWindow,
  timer: Timer,
  'warning-circle-fill': WarningCircle,
  waveform: Waveform,
  wrench: Wrench,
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
