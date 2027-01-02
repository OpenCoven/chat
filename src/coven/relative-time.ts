/**
 * The sidebar's recency caption. The Coven CLI reports `updated_at` as a
 * string it does not promise to make parseable, so anything `Date.parse`
 * rejects yields no caption rather than a bogus one.
 */
export function formatRelativeTime(value: string | undefined, now: number = Date.now()): string {
  const time = activityTime(value);
  if (!Number.isFinite(time)) return '';
  const elapsed = now - time;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (elapsed < minute) return 'now';
  if (elapsed < hour) return `${Math.floor(elapsed / minute)}m`;
  if (elapsed < day) return `${Math.floor(elapsed / hour)}h`;
  if (elapsed < 7 * day) return `${Math.floor(elapsed / day)}d`;
  return calendarDay(time, now) ?? String(new Date(time).getFullYear());
}

// A keystroke can redraw every dated row. Reuse the two formats within that
// synchronous batch, then release them so a system time zone change takes
// effect on the next render. Never cache conversation dates or text.
let formats: { day: Intl.DateTimeFormat; timestamp: Intl.DateTimeFormat } | undefined;
function localFormats() {
  if (!formats) {
    formats = {
      day: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }),
      timestamp: new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }),
    };
    queueMicrotask(() => {
      formats = undefined;
    });
  }
  return formats;
}

/**
 * "Sep 1" for a time earlier this year, or nothing for an earlier year. Local
 * time, like `formatAbsoluteTime`, so the list, the header and the inspector
 * name the same day.
 */
function calendarDay(time: number, now: number): string | undefined {
  const date = new Date(time);
  if (date.getFullYear() !== new Date(now).getFullYear()) return undefined;
  return localFormats().day.format(date);
}

/** The full timestamp for a tooltip, or nothing when the value is not a date. */
export function formatAbsoluteTime(value: string | undefined): string {
  const time = activityTime(value);
  if (!Number.isFinite(time)) return '';
  return localFormats().timestamp.format(time);
}

/** Milliseconds since the epoch for sorting, or `-Infinity` when unknown. */
export function activityTime(value: string | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  // Date.parse can normalize April 31 to May 1. Validate the written day
  // before applying the offset, which may legitimately cross midnight.
  const date = /^(\d{4})-(\d{2})-(\d{2})(?=$|[Tt ])/.exec(value.trim());
  if (date) {
    const year = Number(date[1]);
    const month = Number(date[2]);
    const day = Number(date[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const limit = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
    if (month < 1 || month > 12 || day < 1 || day > limit) return Number.NEGATIVE_INFINITY;
  }
  const time = Date.parse(value);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * The thread header's caption for a chat's last activity, in words. Empty for
 * a value that is not a date, so the header never shows a wrong caption.
 */
export function formatUpdatedCaption(value: string | undefined, now: number = Date.now()): string {
  const time = activityTime(value);
  if (!Number.isFinite(time)) return '';
  const elapsed = now - time;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (elapsed < minute) return 'Updated just now';
  if (elapsed < hour) return `Updated ${Math.floor(elapsed / minute)}m ago`;
  if (elapsed < day) return `Updated ${Math.floor(elapsed / hour)}h ago`;
  if (elapsed < 7 * day) return `Updated ${Math.floor(elapsed / day)}d ago`;
  const date = calendarDay(time, now);
  return date ? `Updated ${date}` : `Updated in ${new Date(time).getFullYear()}`;
}

/** A run's elapsed time: seconds under a minute, then minutes and seconds, then hours and minutes. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
