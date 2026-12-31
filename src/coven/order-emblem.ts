// The Nine Orders, as Cave names them in `src/lib/familiar-orders.ts`. The tiles
// in `public/familiar-orders/` are Cave's, byte for byte.
const ORDERS = new Set([
  'supreme',
  'builder',
  'weaver',
  'examiner',
  'muse',
  'sentinel',
  'strategist',
  'herald',
  'keeper',
]);

/**
 * The tile for a familiar's declared Order, or undefined when it has no known
 * one. The Supreme is the lioness unless the pronouns are only masculine.
 */
export function orderEmblem(order?: string, pronouns?: string): string | undefined {
  const id = order?.trim().toLowerCase();
  if (!id || !ORDERS.has(id)) return undefined;
  if (id === 'supreme') {
    const words = pronouns?.toLowerCase().split(/[^a-z]+/) ?? [];
    const masculine = words.some((word) => ['he', 'him', 'his'].includes(word));
    const feminine = words.some((word) => ['she', 'her', 'hers'].includes(word));
    if (masculine && !feminine) return '/familiar-orders/supreme-lion.webp';
  }
  return `/familiar-orders/${id}.webp`;
}
