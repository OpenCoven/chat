/**
 * The window's one notice, empty state, state label and limited field. They
 * began in the inspector (#944), so their first names say so.
 * Spec: docs/superpowers/specs/2026-12-14-missions-recall-polish.md (#944).
 *
 * Like the rest of src/design, nothing here imports from src/coven or src/ui:
 * a caller passes its own controls (a copy button, an action) as children.
 */
import { type ChangeEvent, forwardRef, type HTMLAttributes, type ReactNode, useId } from 'react';
import { cx } from './familiars-ui';
import { Icon, type IconName } from './minimal-icons';

export type NoticeTone = 'neutral' | 'warning' | 'danger';

const NOTICE_ICON: Record<NoticeTone, IconName> = {
  neutral: 'info',
  warning: 'warning-circle-fill',
  danger: 'warning-circle-fill',
};

type InspectorNoticeProps = Omit<HTMLAttributes<HTMLElement>, 'title'> &
  Readonly<{
    tone?: NoticeTone;
    title: ReactNode;
    /** One sentence: what happened, or what to do next. */
    children?: ReactNode;
    /** At most one action, drawn under the words. */
    action?: ReactNode;
    /**
     * Below a rule, full width: usually a "Technical details" disclosure.
     * Kept out of the alert, so opening it doesn't re-read the notice.
     */
    details?: ReactNode;
    /** Announce the title and body when the notice appears. */
    alert?: boolean;
  }>;

/**
 * A plain title and one sentence, with at most one action. Generalized from
 * the Missions error card, which was the pattern worth keeping.
 */
export const InspectorNotice = forwardRef<HTMLElement, InspectorNoticeProps>(
  function InspectorNotice(
    { tone = 'neutral', title, children, action, details, alert = false, className, ...rest },
    ref,
  ) {
    const titleId = useId();
    return (
      // Only the title and body are the alert. A busy label or an opened
      // disclosure changes inside the notice, and inside an (atomic,
      // assertive) alert each change would re-read all of it.
      // biome-ignore lint/a11y/useSemanticElements: a labelled card, not a form fieldset; a fieldset's min-content width would also stop the details wrapping.
      <section
        ref={ref}
        role="group"
        aria-labelledby={titleId}
        className={cx('fr-notice', 'fr-card', `fr-notice--${tone}`, className)}
        {...rest}
      >
        <span className="fr-notice-icon" aria-hidden="true">
          <Icon name={NOTICE_ICON[tone]} size={16} />
        </span>
        <div className="fr-notice-copy" role={alert ? 'alert' : undefined}>
          <p id={titleId} className="fr-notice-title">
            {title}
          </p>
          {children ? <p className="fr-notice-body">{children}</p> : null}
        </div>
        {action ? <div className="fr-notice-action">{action}</div> : null}
        {details ? <div className="fr-notice-details">{details}</div> : null}
      </section>
    );
  },
);

/**
 * A quiet, centered state: what's missing here and, at most, one way on.
 * `page` is the same thing at the size of the whole conversation.
 */
export function InspectorEmpty({
  title,
  children,
  action,
  icon,
  size = 'panel',
  className,
}: Readonly<{
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  icon?: IconName;
  size?: 'panel' | 'page';
  className?: string;
}>) {
  return (
    <div
      className={cx('fr-inspector-empty', size === 'page' && 'fr-inspector-empty--page', className)}
    >
      {icon ? (
        <span className="fr-inspector-empty-icon" aria-hidden="true">
          <Icon name={icon} size={20} />
        </span>
      ) : null}
      <p className="fr-inspector-empty-title">{title}</p>
      {children ? <p className="fr-inspector-empty-text">{children}</p> : null}
      {action ?? null}
    </div>
  );
}

export type PillTone = 'neutral' | 'active' | 'success' | 'warning' | 'danger';

/**
 * A short state label with a tone. The words carry the meaning; the tone
 * only repeats it, so it never relies on colour alone.
 */
export function StatusPill({
  tone = 'neutral',
  children,
  className,
}: Readonly<{ tone?: PillTone; children: ReactNode; className?: string }>) {
  return (
    <span className={cx('fr-pill', `fr-pill--${tone}`, className)}>
      {tone === 'active' ? <span className="fr-pill-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

const encoder = new TextEncoder();

/** How a limit is counted: characters people see, or UTF-8 bytes. */
export type CountUnit = 'characters' | 'bytes';

export function measure(value: string, unit: CountUnit): number {
  return unit === 'bytes' ? encoder.encode(value).length : [...value].length;
}

function formatCount(n: number, unit: CountUnit): string {
  if (unit === 'characters' || n < 1024) return n.toLocaleString();
  return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
}

type CountedFieldProps = Readonly<{
  id: string;
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  limit: number;
  unit?: CountUnit;
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  /** The counter shows from this share of the limit; below it, it stays hidden. */
  showFrom?: number;
  className?: string;
  inputClassName?: string;
  autoComplete?: string;
  disabled?: boolean;
  /** A hard cap in characters, separate from the counted limit. */
  maxLength?: number;
}>;

/**
 * A labelled field with a limit. The counter appears as the value nears the
 * limit, takes the warning tone past 90%, and over the limit says by how
 * much, marks the field invalid and describes it.
 */
export const CountedField = forwardRef<HTMLInputElement & HTMLTextAreaElement, CountedFieldProps>(
  function CountedField(
    {
      id,
      label,
      value,
      onChange,
      limit,
      unit = 'characters',
      multiline = false,
      rows = 4,
      placeholder,
      showFrom = 0.8,
      className,
      inputClassName,
      autoComplete = 'off',
      disabled,
      maxLength,
    },
    ref,
  ) {
    const used = measure(value, unit);
    const over = used > limit;
    const near = !over && used > limit * 0.9;
    const shown = used >= limit * showFrom;
    const counterId = `${id}-count`;
    const text = over
      ? `${formatCount(used - limit, unit)} over the ${formatCount(limit, unit)} limit`
      : `${formatCount(used, unit)} of ${formatCount(limit, unit)}`;
    const props = {
      id,
      value,
      placeholder,
      autoComplete,
      disabled,
      maxLength,
      className: cx('fr-input', multiline && 'fr-textarea', 'fr-counted-input', inputClassName),
      'aria-invalid': over || undefined,
      'aria-describedby': shown ? counterId : undefined,
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        onChange(e.target.value),
    };
    return (
      <div className={cx('fr-counted', className)}>
        <div className="fr-counted-head">
          <label htmlFor={id} className="fr-counted-label">
            {label}
          </label>
          {shown ? (
            <span
              id={counterId}
              className={cx(
                'fr-counted-count',
                near && 'fr-counted-count--near',
                over && 'fr-counted-count--over',
              )}
            >
              {text}
            </span>
          ) : null}
        </div>
        {multiline ? <textarea ref={ref} rows={rows} {...props} /> : <input ref={ref} {...props} />}
      </div>
    );
  },
);

export { InspectorEmpty as EmptyState, InspectorNotice as Notice };
