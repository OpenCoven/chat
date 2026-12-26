import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Guards for the page under the window.
 *
 * Until 2026-12 this sheet carried the August foundation: a near-black palette
 * with cyan focus and violet selection. That design is superseded (Val's
 * palette answer on #1095), and its colours now live in one place,
 * src/design/familiars-shell.css, whose own test checks their contrast. What
 * still matters here is what the sheet does to every element.
 */

const stylesheet = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
const shell = readFileSync(resolve(process.cwd(), 'src/design/familiars-shell.css'), 'utf8');
// Checks look at CSS, not at prose about CSS.
const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '');

describe('the page under the window', () => {
  it('declares no colour, face or token of its own', () => {
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/\b(?:rgba?|hsla?)\(/);
    expect(css).not.toMatch(/^\s*--[a-z]/m);
    expect(css).toMatch(/font-family: var\(--font-inter\);/);
  });

  it('uses only tokens the shell declares on the document root', () => {
    const declared = new Set([...shell.matchAll(/^\s*(--[a-z-]+):/gm)].map((m) => m[1]));
    const used = [...css.matchAll(/var\((--[a-z-]+)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((name) => !declared.has(name))).toEqual([]);
  });

  it('draws the focus ring in the shared ring colour, offset from the element', () => {
    const focus = css.match(/:focus-visible\s*\{([\s\S]*?)\}/)?.[1];
    expect(focus).toContain('var(--ring-focus)');
    expect(focus).toContain('outline-offset');
  });

  it('scopes focus rings to keyboard interaction', () => {
    // A bare :focus rule puts a ring on every mouse click, which is why people
    // remove focus styling entirely and lose it for keyboard users too.
    expect(css.match(/(?<![-\w]):focus(?![-\w(])/g), 'use :focus-visible').toBeNull();
  });

  it('removes nonessential motion under prefers-reduced-motion', () => {
    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1];
    // Every element, by selector rather than by name.
    expect(reduced).toMatch(/\*,\s*\*::before,\s*\*::after/);
    expect(reduced).toContain('animation-duration: 0.01ms !important');
    expect(reduced).toContain('transition-duration: 0.01ms !important');
  });

  it('honours an increased-contrast preference', () => {
    expect(shell).toContain('@media (prefers-contrast: more)');
  });

  it('avoids terminal cosplay', () => {
    expect(`${stylesheet}${shell}`).not.toMatch(/scanline|scan-line/i);
    expect(css).not.toMatch(/monospace/);
  });
});
