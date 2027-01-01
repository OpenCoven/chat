import type { ComponentProps } from 'react';

import { cn, type Density } from './utils';

/**
 * Vendored from OpenCoven/ui (`components/ui/textarea.tsx`), plus the one
 * behaviour a chat composer cannot do without and the library leaves to the
 * consumer: growing with its draft.
 *
 * Without native content sizing, estimate each line independently. Stop
 * once the visible row budget is full, even for a large pasted document.
 */
export type TextareaProps = ComponentProps<'textarea'> &
  Readonly<{
    density?: Density;
    /** Grow with the draft between `minRows` and `maxRows`. */
    autoGrow?: boolean;
    minRows?: number;
    maxRows?: number;
  }>;

const WRAP_THRESHOLD = 90;

export function rowsFor(value: string, minRows: number, maxRows: number): number {
  let rows = 1;
  let column = 0;
  let carriage = false;
  for (const character of value) {
    if (rows >= maxRows) return maxRows;
    if (character === '\n' || character === '\r') {
      if (!(carriage && character === '\n')) rows++;
      column = 0;
    } else if (++column > WRAP_THRESHOLD) {
      rows++;
      column = 1;
    }
    carriage = character === '\r';
  }
  return Math.min(maxRows, Math.max(minRows, rows));
}

export function Textarea({
  className,
  density = 'default',
  autoGrow = true,
  minRows = 2,
  maxRows = 8,
  rows,
  value,
  ...props
}: TextareaProps) {
  const grown = autoGrow && typeof value === 'string' ? rowsFor(value, minRows, maxRows) : rows;

  return (
    <textarea
      data-slot="textarea"
      data-density={density}
      className={cn('oc-textarea', className)}
      rows={grown}
      value={value}
      {...props}
    />
  );
}
