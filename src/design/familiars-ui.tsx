import { type ButtonHTMLAttributes, forwardRef, type ReactNode, useId, useState } from 'react';

import { Icon, type IconName } from './minimal-icons';

/**
 * The shared controls: buttons, segmented choices, the thinking indicator and
 * the disclosure. Fields are in controls.tsx, sheets in dialog.tsx, notices and
 * empty states in inspector.tsx, small surfaces in surfaces.tsx. Every style is
 * in familiars-shell.css; docs/design-authority.md says when to use which.
 */

export type InspectorTab = 'overview' | 'recall' | 'activity' | 'handoffs' | 'missions' | 'screen';
export const INSPECTOR_TABS: readonly InspectorTab[] = [
  'overview',
  'recall',
  'activity',
  'handoffs',
  'missions',
  'screen',
];

/** Join class names, dropping the falsy ones. */
export function cx(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function titleCase(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';

export type FamButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  Readonly<{
    /** `primary` is the one action a view leads to; `danger` removes or stops something. */
    variant?: ButtonVariant;
    size?: 'sm' | 'md';
    leadingIcon?: IconName;
    fullWidth?: boolean;
    /** The action is under way: the icon turns and the label stays readable. */
    busy?: boolean;
  }>;

export const FamButton = forwardRef<HTMLButtonElement, FamButtonProps>(function FamButton(
  {
    variant = 'secondary',
    size = 'md',
    leadingIcon,
    fullWidth,
    busy,
    className,
    children,
    type = 'button',
    ...rest
  },
  ref,
) {
  const icon = busy ? 'arrow-clockwise' : leadingIcon;
  return (
    <button
      ref={ref}
      type={type}
      className={cx(
        'fr-btn',
        `fr-btn--${variant}`,
        `fr-btn--${size}`,
        fullWidth && 'fr-btn--full',
        className,
      )}
      data-busy={busy || undefined}
      {...rest}
    >
      {icon ? (
        <span className="fr-btn-icon" aria-hidden="true">
          <Icon name={icon} size={14} />
        </span>
      ) : null}
      {children}
    </button>
  );
});

type FamIconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  Readonly<{
    icon: IconName;
    /** The accessible name; also the tooltip unless `title` says otherwise. */
    label: string;
    size?: 'xs' | 'sm' | 'md';
    /** Mirror the glyph, as the design does for the inspector's sidebar icon. */
    flip?: boolean;
    /** Only text for assistive technology, such as a live region. */
    children?: ReactNode;
  }>;

const ICON_SIZE = { xs: 14, sm: 15, md: 16 } as const;

export const FamIconButton = forwardRef<HTMLButtonElement, FamIconButtonProps>(
  function FamIconButton(
    { icon, label, size = 'md', flip, className, title, type = 'button', children, ...rest },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        className={cx('fr-icon-btn', `fr-icon-btn--${size}`, flip && 'fr-flip', className)}
        aria-label={label}
        title={title ?? label}
        {...rest}
      >
        <Icon name={icon} size={ICON_SIZE[size]} />
        {children}
      </button>
    );
  },
);

/**
 * A whole row, card or title that can be pressed. It brings the pointer, focus
 * ring and disabled state; what is inside, and how it is laid out, is the
 * caller's own class.
 */
export const RowButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function RowButton({ className, type = 'button', ...rest }, ref) {
    return <button ref={ref} type={type} className={cx('fr-row-btn', className)} {...rest} />;
  },
);

type SegmentedProps<T extends string> = Readonly<{
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  getLabel: (value: T) => string;
  label: string;
  /** `tabs` draws a line under the current one, for switching a panel's contents. */
  variant?: 'segmented' | 'tabs';
}>;

/**
 * A row of mutually exclusive buttons.
 *
 * `aria-pressed` rather than a tablist: the design system renders it as a
 * group of toggles, and the inspector's panels are one region whose contents
 * change rather than three panels that exist at once.
 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  getLabel,
  label,
  variant = 'segmented',
}: SegmentedProps<T>) {
  return (
    <fieldset aria-label={label} className={cx('fr-segmented', `fr-segmented--${variant}`)}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          className="fr-segmented-option"
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {getLabel(option)}
        </button>
      ))}
    </fieldset>
  );
}

export function ThinkingIndicator({ label }: { label: string }) {
  return (
    <output className="fr-thinking" aria-live="polite">
      <span className="fr-thinking-dots" aria-hidden="true">
        <span className="fr-thinking-dot" />
        <span className="fr-thinking-dot" />
        <span className="fr-thinking-dot" />
      </span>
      <span>{label}</span>
    </output>
  );
}

export type DisclosureProps = Readonly<{
  /** Visible, non-empty text naming the section. */
  label: string;
  /** A short hint that helps the reader decide to open it, e.g. "Exact values · 2 missions". */
  summary?: string;
  /** Status chips shown before the chevron. */
  trailing?: ReactNode;
  /** Controlled state. */
  open?: boolean;
  /** Uncontrolled initial state. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  triggerClassName?: string;
  /** Only to add context, e.g. "Bash tool arguments". */
  'aria-label'?: string;
  children: ReactNode;
}>;

/**
 * The one control for every expandable section (docs/design-authority.md#disclosures).
 * The whole row is a native button with `aria-expanded`, so Enter and Space work
 * and focus is visible on the full row.
 */
export function Disclosure({
  label,
  summary,
  trailing,
  open,
  defaultOpen = false,
  onOpenChange,
  className,
  triggerClassName,
  'aria-label': ariaLabel,
  children,
}: DisclosureProps) {
  const panelId = useId();
  const [inner, setInner] = useState(defaultOpen);
  if (label.trim() === '') {
    throw new Error('Disclosure needs a non-empty visible label.');
  }
  // A contextual name replaces the button's contents for assistive
  // technology. Keep visible hints available without repeating the name.
  const summaryId = ariaLabel && summary ? `${panelId}-summary` : undefined;
  const statusId = ariaLabel && trailing ? `${panelId}-status` : undefined;
  const isOpen = open ?? inner;
  const toggle = () => {
    const next = !isOpen;
    if (open === undefined) setInner(next);
    onOpenChange?.(next);
  };

  return (
    <div className={cx('fr-disclosure', className)} data-open={isOpen ? 'true' : 'false'}>
      <button
        type="button"
        className={cx('fr-disclosure-trigger', triggerClassName)}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-describedby={[summaryId, statusId].filter(Boolean).join(' ') || undefined}
        aria-label={ariaLabel ? `${ariaLabel}: ${label}` : undefined}
        onClick={toggle}
      >
        <span className="fr-disclosure-label">{label}</span>
        {summary ? (
          <>
            {' '}
            <span className="fr-disclosure-summary" id={summaryId}>
              {summary}
            </span>
          </>
        ) : null}
        {trailing ? (
          <span className="fr-disclosure-trailing" id={statusId}>
            {trailing}
          </span>
        ) : null}
        <span className="fr-disclosure-chevron" aria-hidden="true">
          <Icon name="caret-right" size={14} />
        </span>
      </button>
      <div id={panelId} className="fr-disclosure-panel" hidden={!isOpen}>
        {children}
      </div>
    </div>
  );
}
