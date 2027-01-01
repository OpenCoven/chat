import { deepStrictEqual } from 'node:assert';

// The native driver supplies AT-SPI names and level attributes as strings.
export function checkSetupHeadings(headings) {
  deepStrictEqual(headings, [
    { name: 'Set up Coven Chat', level: '1' },
    { name: 'Coven (needed)', level: '2' },
    { name: 'Coven engine (needed)', level: '2' },
    { name: 'Model sign-in (needed)', level: '2' },
    { name: 'A familiar (needed)', level: '2' },
  ]);
}
