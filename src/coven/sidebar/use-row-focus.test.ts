import { describe, expect, it } from 'vitest';
import { rowAfter, stepFrom } from './use-row-focus';

describe('moving between rows', () => {
  it('moves one row at a time and stops at the ends', () => {
    expect(rowAfter('ArrowDown', 0, 3)).toBe(1);
    expect(rowAfter('ArrowDown', 2, 3)).toBe(2);
    expect(rowAfter('ArrowUp', 2, 3)).toBe(1);
    expect(rowAfter('ArrowUp', 0, 3)).toBe(0);
  });

  it('jumps to either end, and leaves other keys and an empty list alone', () => {
    expect(rowAfter('Home', 2, 3)).toBe(0);
    expect(rowAfter('End', 0, 3)).toBe(2);
    expect(rowAfter('Tab', 1, 3)).toBeUndefined();
    expect(rowAfter('ArrowDown', 0, 0)).toBeUndefined();
  });
});

describe('stepping through familiars', () => {
  it('starts at the near end when nobody listed is chosen', () => {
    expect(stepFrom(-1, 1, 3)).toBe(0);
    expect(stepFrom(-1, -1, 3)).toBe(2);
  });

  it('goes to the neighbour, and past an end to nobody', () => {
    const list = ['a', 'b', 'c'];
    expect(list[stepFrom(1, 1, 3)]).toBe('c');
    expect(list[stepFrom(1, -1, 3)]).toBe('a');
    expect(list[stepFrom(2, 1, 3)]).toBeUndefined();
    expect(list[stepFrom(0, -1, 3)]).toBeUndefined();
  });
});
