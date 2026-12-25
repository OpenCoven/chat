/**
 * Form controls. Each keeps the browser's own element, so its role, keyboard
 * behaviour and value handling are the platform's; only the drawing is ours.
 * Styles: the "fields" and "choices" sections of familiars-shell.css.
 */
import {
  forwardRef,
  type InputHTMLAttributes,
  type LabelHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from './familiars-ui';
import { Icon, type IconName } from './minimal-icons';

/** A label over its control, with an optional hint and error under it. */
export function Field({
  label,
  hint,
  error,
  children,
  className,
  ...rest
}: Omit<LabelHTMLAttributes<HTMLLabelElement>, 'children'> &
  Readonly<{ label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }>) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child every caller passes.
    <label className={cx('fr-field', className)} {...rest}>
      <span className="fr-field-label">{label}</span>
      {children}
      {hint ? <span className="fr-field-hint">{hint}</span> : null}
      {error ? <span className="fr-field-error">{error}</span> : null}
    </label>
  );
}

export const TextInput = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & Readonly<{ mono?: boolean }>
>(function TextInput({ className, mono, ...rest }, ref) {
  return (
    <input ref={ref} className={cx('fr-input', mono && 'fr-input--mono', className)} {...rest} />
  );
});

/** A search field: the glyph, the input and, once there's a query, a way to clear it. */
export const SearchField = forwardRef<
  HTMLInputElement,
  InputHTMLAttributes<HTMLInputElement> & Readonly<{ trailing?: ReactNode; icon?: IconName }>
>(function SearchField({ className, trailing, icon = 'magnifying-glass', ...rest }, ref) {
  return (
    <span className={cx('fr-search-field', className)}>
      <Icon name={icon} size={14} />
      <input ref={ref} type="search" autoComplete="off" {...rest} />
      {trailing}
    </span>
  );
});

export const TextArea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function TextArea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx('fr-input', 'fr-textarea', className)} {...rest} />;
});

/** The platform's own menu behind a field that matches the ones beside it. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function Select({ className, children, ...rest }, ref) {
    return (
      <span className={cx('fr-select', className)}>
        <select ref={ref} {...rest}>
          {children}
        </select>
        <Icon name="caret-down" size={12} />
      </span>
    );
  },
);

type ChoiceProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

export const Checkbox = forwardRef<HTMLInputElement, ChoiceProps>(function Checkbox(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} type="checkbox" className={cx('fr-checkbox', className)} {...rest} />;
});

export const Radio = forwardRef<HTMLInputElement, ChoiceProps>(function Radio(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} type="radio" className={cx('fr-radio', className)} {...rest} />;
});

/** A setting that takes effect at once. It's still a checkbox to the browser and to tests. */
export const Switch = forwardRef<HTMLInputElement, ChoiceProps>(function Switch(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} type="checkbox" className={cx('fr-switch', className)} {...rest} />;
});
