import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { orderEmblem } from './order-emblem';

describe('orderEmblem', () => {
  it.each([
    [' Supreme ', 'she/her', 'supreme'],
    ['supreme', undefined, 'supreme'],
    ['supreme', 'he/him', 'supreme-lion'],
    ['supreme', 'he/she', 'supreme'],
    ['WEAVER', 'he/him', 'weaver'],
  ])('maps %s (%s) to %s', (order, pronouns, tile) => {
    expect(orderEmblem(order, pronouns)).toBe(`/familiar-orders/${tile}.webp`);
  });

  it.each([undefined, '', 'dragon', '../builder'])('has no emblem for %s', (order) => {
    expect(orderEmblem(order)).toBeUndefined();
  });

  it('has a bundled tile for every Order', () => {
    const tiles = readdirSync('public/familiar-orders').sort();
    const orders = 'builder examiner herald keeper muse sentinel strategist supreme weaver'.split(
      ' ',
    );
    expect(tiles).toEqual([...orders.map((order) => `${order}.webp`), 'supreme-lion.webp'].sort());
    for (const order of orders) expect(tiles).toContain(orderEmblem(order)?.split('/').pop());
  });
});
