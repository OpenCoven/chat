/** Small shared surfaces and marks. Tokens only, so both schemes follow. */
import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';
import { cx } from './familiars-ui';

/** A panel floating over the window: a picker, a list of matches, a filter sheet. */
export const Popover = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function Popover(
  { className, ...rest },
  ref,
) {
  return <div ref={ref} className={cx('fr-popover', className)} {...rest} />;
});

/** A group's name over the group, with an optional control on the same line. */
export function SectionHeading({
  children,
  as: Tag = 'h3',
  id,
  action,
  className,
}: Readonly<{
  children: ReactNode;
  as?: 'h2' | 'h3' | 'h4' | 'span';
  id?: string;
  action?: ReactNode;
  className?: string;
}>) {
  return (
    <div className={cx('fr-section-heading', className)}>
      <Tag id={id}>{children}</Tag>
      {action ?? null}
    </div>
  );
}

/** Placeholder lines while something loads. The caller says what is loading. */
export function Skeleton({
  lines = 3,
  className,
}: Readonly<{ lines?: number; className?: string }>) {
  return (
    <span className={cx('fr-skeleton', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, line) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: identical, fixed-order placeholder lines.
        <span key={line} />
      ))}
    </span>
  );
}

/** A small fact or filter: a scope, a topic, a file kind. */
export function Chip({
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & Readonly<{ children: ReactNode }>) {
  return (
    <span className={cx('fr-chip', className)} {...rest}>
      {children}
    </span>
  );
}

export function Kbd({
  children,
  className,
}: Readonly<{ children: ReactNode; className?: string }>) {
  return <kbd className={cx('fr-kbd', className)}>{children}</kbd>;
}
