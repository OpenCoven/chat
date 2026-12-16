import { describe, expect, it } from 'vitest';
import {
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
