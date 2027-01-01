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

// Date's multi-argument constructor maps years below 100 into the 1900s.
// Round-trip the fields so an impossible day cannot move a filter into another month.
function calendarStart(value: string): Date | undefined {
  const fields = CALENDAR_DATE.exec(value);
  if (!fields) return undefined;
  const date = new Date(2000, 0, 1);
  date.setFullYear(Number(fields[1]), Number(fields[2]) - 1, Number(fields[3]));
  return localDate(date) === value ? date : undefined;
}

/** The instant a value names, or undefined when it isn't a date. */
export function recallTime(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  if (CALENDAR_DATE.test(value)) return calendarStart(value);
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

/**
 * The heading a result sits under: Future, Today, Yesterday, This week, Last week,
 * then the month. Weeks run Monday to Sunday, as the Last week filter does.
 */
export function groupLabel(value: string | undefined, now = new Date()): string {
  const date = recallTime(value);
  if (!date) return 'Undated';
  const ago = daysAgo(date, now);
  if (ago < 0) return 'Future';
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  const day = localDate(date);
  const [start, end] = lastWeek(now);
  if (day > end) return 'This week';
  if (day >= start) return 'Last week';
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

export function localDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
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

/** The instant a calendar date starts where the reader is, `days` later if asked. */
function dayStart(value: string, days = 0): string {
  const start = calendarStart(value);
  if (!start) return value;
  if (days) {
    start.setDate(start.getDate() + days);
    start.setHours(0, 0, 0, 0);
  }
  const instant = start.toISOString();
  // Past year 9999 the text grows a sign and more digits; keep the plain date.
  return instant.length === 24 ? instant : value;
}

/**
 * The two ends the host compares for a From and Through range: the instant the
 * first day starts here, and the instant the day after the last one does. The
 * offset is worked out for each end, so a range across a clock change is exact.
 */
export function dayBounds(after: string, before: string): { after: string; before: string } {
  return { after: dayStart(after), before: dayStart(before, 1) };
}

/** A chip's words for a date range: "Dec 1 – Dec 7", "From Dec 1", "Through Dec 7". */
export function rangeLabel(after: string, before: string, now = new Date()): string {
  if (after && after === before) return dayLabel(after, now);
  if (after && before) return `${dayLabel(after, now)} – ${dayLabel(before, now)}`;
  if (after) return `From ${dayLabel(after, now)}`;
  return `Through ${dayLabel(before, now)}`;
}

/** Lower case without accents, as the host's index compares words. */
const fold = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const WORD = /[\p{L}\p{N}\p{M}]+/gu;

/**
 * The excerpt split around the words a search matched, for <mark>. Terms
 * match whole words, or a word's beginning when they end in *. A term with
 * punctuation, such as v0.1.2, matches its words in a row. Case and accents
 * are ignored. All as the host searches.
 */
export function highlight(text: string, query: string): { text: string; match: boolean }[] {
  const terms = query
    .trim()
    .split(/\s+/)
    .slice(0, 12)
    .map((term) => ({
      words: (term.match(WORD) ?? []).map(fold).filter(Boolean),
      prefix: term.endsWith('*'),
    }))
    .filter((term) => term.words.length > 0);
  if (!terms.length) return [{ text, match: false }];
  const tokens = [...text.matchAll(WORD)].map((m) => ({
    word: fold(m[0]),
    start: m.index,
    end: m.index + m[0].length,
  }));
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  for (let i = 0; i < tokens.length; i++) {
    // The longest term that starts at this word.
    let length = 0;
    for (const { words, prefix } of terms) {
      const found = words.every((word, n) => {
        const token = tokens[i + n]?.word;
        return prefix && n === words.length - 1 ? token?.startsWith(word) : token === word;
      });
      if (found) length = Math.max(length, words.length);
    }
    const first = tokens[i];
    const last = tokens[i + length - 1];
    if (!length || !first || !last) continue;
    // Another phrase can begin inside the last match and extend past it.
    if (first.start < at) {
      const previous = parts.at(-1);
      if (previous && last.end > at) {
        previous.text += text.slice(at, last.end);
        at = last.end;
      }
      continue;
    }
    if (first.start > at) parts.push({ text: text.slice(at, first.start), match: false });
    parts.push({ text: text.slice(first.start, last.end), match: true });
    at = last.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts;
}
