import { afterEach, describe, expect, it } from 'vitest';
import {
  dayBounds,
  dayLabel,
  dayTimeLabel,
  groupByDay,
  groupLabel,
  highlight,
  lastMonth,
  lastWeek,
  rangeLabel,
  recallTime,
  timeLabel,
} from './recall-dates';

// Wednesday 10 December 2026, mid-afternoon local time.
const now = new Date(2026, 11, 10, 15, 0);

describe('recallTime', () => {
  it('reads a calendar date as that local day, not UTC midnight', () => {
    const date = recallTime('2026-12-01');
    expect([date?.getFullYear(), date?.getMonth(), date?.getDate()]).toEqual([2026, 11, 1]);
  });

  it('reads SQLite’s zoneless datetime as UTC', () => {
    expect(recallTime('2026-12-12 12:30:01')?.toISOString()).toBe('2026-12-12T12:30:01.000Z');
  });

  it('gives nothing for a value that isn’t a date', () => {
    expect(recallTime('soon')).toBeUndefined();
    expect(recallTime('')).toBeUndefined();
  });
});

describe('labels', () => {
  it('names the day, with the year only outside this one', () => {
    expect(dayLabel('2026-12-01', now)).toBe('Dec 1');
    expect(dayLabel('2025-12-01', now)).toBe('Dec 1, 2025');
  });

  it('adds the local time only for a value that has one', () => {
    const local = new Date(2026, 11, 9, 14, 5);
    expect(timeLabel(local.toISOString())).toBe('2:05 PM');
    expect(dayTimeLabel(local.toISOString(), now)).toBe('Dec 9, 2:05 PM');
    expect(timeLabel('2026-12-09')).toBe('');
    expect(dayTimeLabel('2026-12-09', now)).toBe('Dec 9');
  });

  it('headings run Today, Yesterday, This week, Last week, then the month', () => {
    expect(groupLabel(new Date(2026, 11, 10, 1).toISOString(), now)).toBe('Today');
    expect(groupLabel('2026-12-09', now)).toBe('Yesterday');
    // The week began on Monday the 7th, as the Last week filter counts it.
    expect(groupLabel('2026-12-07', now)).toBe('This week');
    expect(groupLabel('2026-12-06', now)).toBe('Last week');
    expect(groupLabel(lastWeek(now)[0], now)).toBe('Last week');
    expect(groupLabel('2026-11-29', now)).toBe('November 2026');
  });

  it('names a range the way the chip shows it', () => {
    expect(rangeLabel('2026-12-01', '2026-12-01', now)).toBe('Dec 1');
    expect(rangeLabel('2026-12-01', '2026-12-07', now)).toBe('Dec 1 – Dec 7');
    expect(rangeLabel('2026-12-01', '', now)).toBe('From Dec 1');
    expect(rangeLabel('', '2026-12-07', now)).toBe('Through Dec 7');
  });
});

describe('presets', () => {
  it('last week is the previous Monday to Sunday in the local calendar', () => {
    expect(lastWeek(now)).toEqual(['2026-11-30', '2026-12-06']);
    // On a Monday, last week ended yesterday.
    expect(lastWeek(new Date(2026, 11, 7, 9))).toEqual(['2026-11-30', '2026-12-06']);
    // On a Sunday, the week in progress isn't over.
    expect(lastWeek(new Date(2026, 11, 13, 9))).toEqual(['2026-11-30', '2026-12-06']);
  });

  it('last month is the whole previous calendar month, across a year end', () => {
    expect(lastMonth(now)).toEqual(['2026-11-01', '2026-11-30']);
    expect(lastMonth(new Date(2027, 0, 15))).toEqual(['2026-12-01', '2026-12-31']);
  });
});

describe('groupByDay', () => {
  const day = (d: string) => d;

  it('groups results that arrive newest first', () => {
    const groups = groupByDay(['2026-12-10', '2026-12-09', '2026-12-08', '2026-11-02'], day, now);
    expect(groups?.map((g) => [g.label, g.items.length])).toEqual([
      ['Today', 1],
      ['Yesterday', 1],
      ['This week', 1],
      ['November 2026', 1],
    ]);
  });

  it('leaves results ranked by relevance ungrouped', () => {
    expect(groupByDay(['2026-12-01', '2026-12-09'], day, now)).toBeUndefined();
    expect(groupByDay(['2026-12-01', 'not a date'], day, now)).toBeUndefined();
  });
});

describe('highlight', () => {
  it('marks whole words, ignoring case', () => {
    expect(highlight('Search the Archive, not archives.', 'archive')).toEqual([
      { text: 'Search the ', match: false },
      { text: 'Archive', match: true },
      { text: ', not archives.', match: false },
    ]);
  });

  it('marks a word’s beginning for a trailing asterisk', () => {
    const marked = highlight('arch and archive and search', 'arch*')
      .filter((p) => p.match)
      .map((p) => p.text);
    expect(marked).toEqual(['arch', 'archive']);
  });

  it('marks a term with punctuation as its words in a row, not each on its own', () => {
    const marked = (text: string, query: string) =>
      highlight(text, query)
        .filter((p) => p.match)
        .map((p) => p.text);
    expect(marked('Shipped v0.1.2 with 2 fixes', 'v0.1.2')).toEqual(['v0.1.2']);
    expect(marked('Use node.js, not node', 'node.js')).toEqual(['node.js']);
    expect(marked('v0.1.10 and v0.2.1', 'v0.1*')).toEqual(['v0.1']);
  });

  it('ignores accents either way round, and keeps the text as written', () => {
    expect(highlight('the café', 'cafe').at(-1)).toEqual({ text: 'café', match: true });
    expect(highlight('the cafe\u0301', 'café').at(-1)).toEqual({
      text: 'cafe\u0301',
      match: true,
    });
  });

  it('marks nothing for an empty search', () => {
    expect(highlight('Keep it', '  ')).toEqual([{ text: 'Keep it', match: false }]);
  });
});

describe('dayBounds', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  it.each([
    ['America/Los_Angeles', '2026-12-07T08:00:00.000Z', '2026-12-08T08:00:00.000Z'],
    ['Asia/Kolkata', '2026-12-06T18:30:00.000Z', '2026-12-07T18:30:00.000Z'],
    ['Pacific/Kiritimati', '2026-12-06T10:00:00.000Z', '2026-12-07T10:00:00.000Z'],
    ['UTC', '2026-12-07T00:00:00.000Z', '2026-12-08T00:00:00.000Z'],
  ])('covers one whole day in %s', (name, after, before) => {
    process.env.TZ = name;
    expect(dayBounds('2026-12-07', '2026-12-07')).toEqual({ after, before });
  });

  it('follows the clock change inside a range', () => {
    process.env.TZ = 'America/Los_Angeles';
    // Clocks went back on 1 November 2026, so the range is an hour longer.
    expect(dayBounds('2026-10-31', '2026-11-01')).toEqual({
      after: '2026-10-31T07:00:00.000Z',
      before: '2026-11-02T08:00:00.000Z',
    });
  });

  it('leaves an open end open, and a date it can’t place as typed', () => {
    process.env.TZ = 'America/Los_Angeles';
    expect(dayBounds('', '')).toEqual({ after: '', before: '' });
    expect(dayBounds('12026-12-07', '9999-12-31')).toEqual({
      after: '12026-12-07',
      before: '9999-12-31',
    });
  });

  it('reads a half-typed year as that year', () => {
    process.env.TZ = 'UTC';
    expect(dayBounds('0020-12-07', '').after).toBe('0020-12-07T00:00:00.000Z');
  });

  it('puts a result inside the filter exactly when its heading is in the range', () => {
    process.env.TZ = 'America/Los_Angeles';
    // Sunday 9 PM here is already Monday in UTC.
    const sunday = '2026-12-07T05:00:00.123456789Z';
    const wednesday = new Date('2026-12-10T23:00:00Z');
    const { after, before } = dayBounds(...lastWeek(wednesday));
    expect(groupLabel(sunday, wednesday)).toBe('Last week');
    expect(sunday >= after.slice(0, 19) && sunday < before.slice(0, 19)).toBe(true);
  });
});

describe('calendar input integrity', () => {
  it('keeps the year in an early calendar date aligned with the selected filter', () => {
    expect(recallTime('0020-12-07')?.getFullYear()).toBe(20);
    expect(rangeLabel('0020-12-07', '', now)).toBe('From Dec 7, 20');
  });

  it.each(['2026-02-29', '2026-04-31', '2026-13-01', '2026-00-03', '2026-01-00'])(
    'does not roll %s into another month',
    (value) => {
      expect(recallTime(value)).toBeUndefined();
      expect(dayLabel(value, now)).toBe(value);
      expect(groupByDay([value], (item) => item, now)).toBeUndefined();
      expect(dayBounds(value, value)).toEqual({ after: value, before: value });
    },
  );

  it('accepts a valid leap day', () => {
    expect(dayLabel('2024-02-29', now)).toBe('Feb 29, 2024');
  });
});

it('separates later calendar days from results later today', () => {
  const days = ['2027-01-01', '2026-12-11', new Date(2026, 11, 10, 22).toISOString(), '2026-12-09'];
  expect(groupByDay(days, (value) => value, now)).toEqual([
    { label: 'Future', items: days.slice(0, 2) },
    { label: 'Today', items: days.slice(2, 3) },
    { label: 'Yesterday', items: days.slice(3) },
  ]);
});

it('marks the union of overlapping phrases without duplicating the excerpt', () => {
  expect(highlight('Ship a-b-c-d now!', 'a-b b-c c-d b')).toEqual([
    { text: 'Ship ', match: false },
    { text: 'a-b-c-d', match: true },
    { text: ' now!', match: false },
  ]);
  expect(highlight('Café au lait', 'cafe-au au-lai*')).toEqual([
    { text: 'Café au lait', match: true },
  ]);
});

it('ignores a wildcard with only detached combining marks instead of marking every word', () => {
  expect(highlight('Café au lait', '\u0301*')).toEqual([{ text: 'Café au lait', match: false }]);
});
