/**
 * Recall's dates in the reader's own calendar, like the rest of Chat (#944).
 *
 * The host reports three kinds of value:
 * - a passage's `day`: the ledger's `created_at`, an ISO timestamp in UTC;
 * - a memory's `changed`: SQLite's `datetime('now')`, UTC without a zone;
 * - a calendar date (`YYYY-MM-DD`), which names a day, not an instant.
 * A calendar date is shown as that day; anything with a time is converted.
 */

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SQLITE_UTC = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;

/** The instant a value names, or undefined when it isn't a date. */
export function recallTime(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const calendar = CALENDAR_DATE.exec(value);
  if (calendar) return new Date(Number(calendar[1]), Number(calendar[2]) - 1, Number(calendar[3]));
  const sqlite = SQLITE_UTC.exec(value);
  const time = Date.parse(sqlite ? `${sqlite[1]}T${sqlite[2]}Z` : value);
  return Number.isNaN(time) ? undefined : new Date(time);
}

const hasTime = (value: string) => !CALENDAR_DATE.test(value);

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Whole local days from `date` to `now`: 0 today, 1 yesterday. */
function daysAgo(date: Date, now: Date) {
  return Math.round((startOfDay(now).getTime() - startOfDay(date).getTime()) / 86_400_000);
}

/** "Dec 12", or "Dec 12, 2025" in another year. */
export function dayLabel(value: string | undefined, now = new Date()): string {
  const date = recallTime(value);
  if (!date) return value ?? '';
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** "2:14 PM" for a value with a time; nothing for a calendar date. */
export function timeLabel(value: string | undefined): string {
  const date = recallTime(value);
  if (!date || !value || !hasTime(value)) return '';
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** "Dec 12, 2:14 PM", or just the day for a calendar date. */
export function dayTimeLabel(value: string | undefined, now = new Date()): string {
  const time = timeLabel(value);
  return time ? `${dayLabel(value, now)}, ${time}` : dayLabel(value, now);
}

/** The heading a result sits under: Today, Yesterday, This week, then the month. */
export function groupLabel(value: string | undefined, now = new Date()): string {
  const date = recallTime(value);
  if (!date) return 'Undated';
  const ago = daysAgo(date, now);
  if (ago <= 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  if (ago < 7) return 'This week';
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/**
 * Consecutive results under one heading each, but only when they arrive
 * newest first. Results ranked by relevance keep their order, ungrouped, so
 * a heading never repeats or reorders what the host ranked.
 */
export function groupByDay<T>(
  items: readonly T[],
  day: (item: T) => string,
  now = new Date(),
): { label: string; items: T[] }[] | undefined {
  const times = items.map((item) => recallTime(day(item))?.getTime());
  if (times.some((t) => t === undefined)) return undefined;
  for (let i = 1; i < times.length; i++) {
    if ((times[i] as number) > (times[i - 1] as number)) return undefined;
  }
  const groups: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = groupLabel(day(item), now);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

function localDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Monday to Sunday of the reader's previous calendar week. */
export function lastWeek(now = new Date()): [string, string] {
  const end = startOfDay(now);
  end.setDate(end.getDate() - ((end.getDay() + 6) % 7) - 1);
  const start = new Date(end);
  start.setDate(start.getDate() - 6);
  return [localDate(start), localDate(end)];
}

/** The first and last day of the reader's previous calendar month. */
export function lastMonth(now = new Date()): [string, string] {
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  const start = new Date(end.getFullYear(), end.getMonth(), 1);
  return [localDate(start), localDate(end)];
}

/** A chip's words for a date range: "Dec 1 – Dec 7", "From Dec 1", "Through Dec 7". */
export function rangeLabel(after: string, before: string, now = new Date()): string {
  if (after && before) return `${dayLabel(after, now)} – ${dayLabel(before, now)}`;
  if (after) return `From ${dayLabel(after, now)}`;
  return `Through ${dayLabel(before, now)}`;
}

/**
 * The excerpt split around the words a search matched, for <mark>. Terms
 * match whole words, or a word's beginning when they end in *, as the host
 * searches; case is ignored.
 */
export function highlight(text: string, query: string): { text: string; match: boolean }[] {
  const terms = query
    .trim()
    .split(/\s+/)
    .slice(0, 12)
    .map((t) => t.toLowerCase())
    .filter((t) => t.replace(/\*$/, '').length > 0);
  if (!terms.length) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  const word = /[\p{L}\p{N}]+/gu;
  let at = 0;
  for (const m of text.matchAll(word)) {
    const token = m[0].toLowerCase();
    const hit = terms.some((t) =>
      t.endsWith('*') ? token.startsWith(t.slice(0, -1)) : token === t,
    );
    if (!hit) continue;
    const start = m.index ?? 0;
    if (start > at) parts.push({ text: text.slice(at, start), match: false });
    parts.push({ text: m[0], match: true });
    at = start + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}
