import { describe, expect, it } from 'vitest';
import { buildRoster, matchesFamiliar } from './roster';

const familiar = (id: string, name = id) => ({ id, name });
const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

describe('the sidebar filter', () => {
  it('matches name, identity, or purpose without regard to case', () => {
    const item = { id: 'fam-astra-01', name: 'Astra', description: 'Reviews pull requests.' };
    expect(matchesFamiliar(item, '')).toBe(true);
    expect(matchesFamiliar(item, '  ')).toBe(true);
    expect(matchesFamiliar(item, 'AST')).toBe(true);
    expect(matchesFamiliar(item, 'astra-01')).toBe(true);
    expect(matchesFamiliar(item, 'pull req')).toBe(true);
    expect(matchesFamiliar(item, 'release')).toBe(false);
    expect(matchesFamiliar({ id: 'x', name: 'Bram' }, 'pull')).toBe(false);
  });

  it('tells a meaningful accent from a plain letter', () => {
    const item = { id: 'a', name: 'Renée', description: 'Cafe\u0301' };
    expect(matchesFamiliar(item, 'RENE\u0301E')).toBe(true);
    expect(matchesFamiliar(item, 'CAFÉ')).toBe(true);
    expect(matchesFamiliar(item, 'Renee')).toBe(false);
  });

  it('matches equivalent Unicode forms', () => {
    expect(matchesFamiliar({ id: 'a', name: 'José' }, 'José')).toBe(true);
  });
});

describe('the roster', () => {
  it('puts the latest activity first and keeps the rest in their own order', () => {
    const { listed } = buildRoster(
      ['quiet', 'old', 'new', 'broken'].map((id) => familiar(id)),
      [
        { familiarId: 'old', updatedAt: '2026-09-01T00:00:00Z' },
        { familiarId: 'new', updatedAt: '2026-09-20T00:00:00Z' },
        { familiarId: 'broken', updatedAt: 'not a date' },
      ],
      false,
    );
    expect(ids(listed)).toEqual(['new', 'old', 'quiet', 'broken']);
  });

  it("takes a familiar's first listed chat as its own", () => {
    const first = { familiarId: 'a', updatedAt: '2026-09-01T00:00:00Z', preview: 'first' };
    const second = { familiarId: 'a', updatedAt: '2026-09-20T00:00:00Z', preview: 'second' };
    const { heads } = buildRoster([familiar('a')], [first, second], false);
    expect(heads.get('a')).toBe(first);
  });

  it('lists archived familiars apart from active ones, and ignores chats with no familiar', () => {
    const all = [familiar('a'), familiar('b')];
    const chats = [{ familiarId: 'b', archived: true }, { updatedAt: '2026-09-20T00:00:00Z' }];
    expect(ids(buildRoster(all, chats, false).listed)).toEqual(['a']);
    expect(ids(buildRoster(all, chats, true).listed)).toEqual(['b']);
  });
});
