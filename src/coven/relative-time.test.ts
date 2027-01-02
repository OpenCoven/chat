import { describe, expect, it, vi } from 'vitest';
import {
  activityTime,
  formatAbsoluteTime,
  formatElapsed,
  formatRelativeTime,
  formatUpdatedCaption,
} from './relative-time';

const now = Date.parse('2026-09-20T12:00:00Z');

// Local wall-clock times, whatever timezone the tests run in. Just after
// midnight and just before it, one of the two falls on a different UTC day
// anywhere but UTC itself, so these catch a date formatted in UTC.
const local = (...parts: [number, number, number, number, number]) =>
  new Date(...parts).toISOString();
const localNow = new Date(2026, 8, 20, 12, 0).getTime();

describe('a list of dated chats', () => {
  it('reuses the two local formats in a render and reads the time zone afresh next turn', async () => {
    const early = local(2026, 8, 1, 0, 30);
    const late = local(2026, 8, 1, 23, 30);
    const expected = [early, late].map((value) =>
      new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }),
    );
    await Promise.resolve();
    // Each toLocale* call formats from scratch. Count those and explicit
    // formatters without depending on elapsed time or machine speed.
    const day = vi.spyOn(Date.prototype, 'toLocaleDateString');
    const timestamp = vi.spyOn(Date.prototype, 'toLocaleString');
    const original = Intl.DateTimeFormat;
    let created = 0;
    Intl.DateTimeFormat = new Proxy(original, {
      construct(target, args) {
        created++;
        return Reflect.construct(target, args);
      },
    });
    const count = () => created + day.mock.calls.length + timestamp.mock.calls.length;
    try {
      for (let row = 0; row < 100; row++) {
        const value = row % 2 === 0 ? early : late;
        expect(formatRelativeTime(value, localNow)).toBe('Sep 1');
        expect(formatUpdatedCaption(value, localNow)).toBe('Updated Sep 1');
        expect(formatAbsoluteTime(value)).toBe(expected[row % 2]);
      }
      expect(count()).toBe(2);
      await Promise.resolve();
      expect(formatAbsoluteTime(late)).toBe(expected[1]);
      expect(count()).toBeGreaterThan(2);
    } finally {
      Intl.DateTimeFormat = original;
      day.mockRestore();
      timestamp.mockRestore();
    }
  });
});

describe('formatRelativeTime', () => {
  it('scales from seconds to days', () => {
    expect(formatRelativeTime('2026-09-20T11:59:40Z', now)).toBe('now');
    expect(formatRelativeTime('2026-09-20T11:35:00Z', now)).toBe('25m');
    expect(formatRelativeTime('2026-09-20T09:00:00Z', now)).toBe('3h');
    expect(formatRelativeTime('2026-09-18T12:00:00Z', now)).toBe('2d');
  });

  it('names the local calendar date and year, as the inspector does', () => {
    expect(formatRelativeTime(local(2026, 8, 1, 0, 30), localNow)).toBe('Sep 1');
    expect(formatRelativeTime(local(2026, 8, 1, 23, 30), localNow)).toBe('Sep 1');
    expect(formatRelativeTime(local(2026, 0, 1, 0, 30), localNow)).toBe('Jan 1');
    expect(formatRelativeTime(local(2025, 11, 31, 23, 30), localNow)).toBe('2025');
  });

  it('treats a date-only value as the CLI reports it', () => {
    expect(formatRelativeTime('2026-09-14', now)).toBe('6d');
  });

  it('shows nothing for a value that is not a date rather than a wrong caption', () => {
    expect(formatRelativeTime('today', now)).toBe('');
    expect(formatRelativeTime('', now)).toBe('');
    expect(formatRelativeTime(undefined, now)).toBe('');
  });

  it('never reports the future as elapsed time', () => {
    expect(formatRelativeTime('2026-09-20T12:05:00Z', now)).toBe('now');
  });
});

describe('formatAbsoluteTime', () => {
  it('names the same local day as the list and header', () => {
    const late = local(2026, 8, 1, 23, 30);
    expect(formatAbsoluteTime(late)).toMatch(/^Sep 1, 2026/);
    expect(formatAbsoluteTime(local(2026, 8, 1, 0, 30))).toMatch(/^Sep 1, 2026/);
  });

  it('gives a full timestamp only for a real date', () => {
    expect(formatAbsoluteTime('2026-09-14T08:30:00Z')).toMatch(/2026/);
    expect(formatAbsoluteTime('today')).toBe('');
  });
});

describe('activityTime', () => {
  it('orders unknown activity after every real timestamp', () => {
    expect(activityTime('2026-09-14')).toBeGreaterThan(activityTime('2026-09-13'));
    expect(activityTime('today')).toBe(Number.NEGATIVE_INFINITY);
    expect(activityTime(undefined)).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('formatUpdatedCaption', () => {
  it('says in words how long ago the chat last moved', () => {
    expect(formatUpdatedCaption('2026-09-20T11:59:40Z', now)).toBe('Updated just now');
    expect(formatUpdatedCaption('2026-09-20T11:35:00Z', now)).toBe('Updated 25m ago');
    expect(formatUpdatedCaption('2026-09-20T09:00:00Z', now)).toBe('Updated 3h ago');
    expect(formatUpdatedCaption('2026-09-18T12:00:00Z', now)).toBe('Updated 2d ago');
  });

  it('names the local calendar date and year, as the inspector does', () => {
    expect(formatUpdatedCaption(local(2026, 8, 1, 0, 30), localNow)).toBe('Updated Sep 1');
    expect(formatUpdatedCaption(local(2026, 8, 1, 23, 30), localNow)).toBe('Updated Sep 1');
    expect(formatUpdatedCaption(local(2025, 11, 31, 23, 30), localNow)).toBe('Updated in 2025');
  });

  it('shows nothing for a value that is not a date', () => {
    expect(formatUpdatedCaption('today', now)).toBe('');
    expect(formatUpdatedCaption(undefined, now)).toBe('');
  });
});

describe('formatElapsed', () => {
  it('scales from seconds to minutes to hours and never goes negative', () => {
    expect(formatElapsed(-500)).toBe('0s');
    expect(formatElapsed(999)).toBe('0s');
    expect(formatElapsed(12_000)).toBe('12s');
    expect(formatElapsed(75_000)).toBe('1m 15s');
    expect(formatElapsed(600_000)).toBe('10m 00s');
    expect(formatElapsed(3_720_000)).toBe('1h 02m');
  });
});

describe('calendar dates reported by the CLI', () => {
  it.each([
    '2026-02-29',
    '1900-02-29T00:00:00Z',
    '2026-04-31T12:15:00Z',
    '2024-02-30 10:00:00',
    '2026-11-31T00:30:00+13:00',
  ])('keeps %s unknown everywhere', (value) => {
    expect(activityTime(value)).toBe(Number.NEGATIVE_INFINITY);
    expect(formatRelativeTime(value, now)).toBe('');
    expect(formatAbsoluteTime(value)).toBe('');
    expect(formatUpdatedCaption(value, now)).toBe('');
  });

  it.each([
    '2000-02-29',
    '2024-02-29T23:00:00-05:00',
    '2026-03-01T01:00:00+14:00',
    'Sep 20, 2026 11:00:00 GMT',
  ])('preserves the instant for %s', (value) => {
    const instant = Date.parse(value);
    expect(activityTime(value)).toBe(instant);
    expect(formatRelativeTime(value, instant + 60_000)).toBe('1m');
    expect(formatAbsoluteTime(value)).toBe(formatAbsoluteTime(new Date(instant).toISOString()));
    expect(formatUpdatedCaption(value, instant + 60_000)).toBe('Updated 1m ago');
  });
});
