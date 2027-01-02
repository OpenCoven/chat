import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { declarations, px } from '../../test/css-rules';
import { FOLDED_WIDTH, REVEAL_WIDTH } from './use-reveal';

/** Guards for the sidebar's stylesheet, read as text. */

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const sidebar = read('src/coven/sidebar/sidebar.css');
const OFF = '.coven-chat:not([data-tier="compact"])';

describe("the sidebar's styles", () => {
  it('reserve the widths the window does', () => {
    const tokens = read('src/coven/chat-app.css');
    expect(tokens).toContain(`--coven-reveal-w: ${REVEAL_WIDTH}px;`);
    expect(tokens).toContain(`--coven-avatar-rail-w: ${FOLDED_WIDTH}px;`);
  });

  it('load after the shell and the window, which they refine at equal weight', () => {
    const imports = [...read('src/coven/chat-layout.tsx').matchAll(/^import '(.+\.css)';$/gm)].map(
      (match) => match[1],
    );
    const at = imports.indexOf('./sidebar/sidebar.css');
    expect(at).toBeGreaterThan(imports.indexOf('../design/familiars-shell.css'));
    expect(at).toBeGreaterThan(imports.indexOf('./chat-app.css'));
  });

  it('are all in one place', () => {
    for (const path of ['src/design/familiars-shell.css', 'src/coven/chat-app.css']) {
      expect(read(path), path).not.toMatch(
        /\.(fr-conv|fr-rail-toggle|fr-sidebar-|fr-empty-glyph|coven-agent-|coven-rail-pin|coven-sidebar-|coven-search-results)/,
      );
    }
  });

  it('sets the familiars list on the frame, with no fill or divider', () => {
    const list = declarations(sidebar, '.coven-chat:not([data-tier="compact"]) .fr-sidebar');
    expect(list.get('background')).toBe('transparent');
    expect(list.get('border-inline-end')).toBe('0');
    expect(list.get('box-shadow')).toBe('none');
  });

  it('folds to exactly the avatar column, by clipping rather than resizing', () => {
    const list = declarations(sidebar, `${OFF} .fr-sidebar`);
    expect(list.get('width')).toBe('var(--coven-reveal-w)');
    expect(list.get('--coven-folded')).toBe(
      'calc(var(--coven-reveal-w) - var(--coven-avatar-rail-w))',
    );
    expect(list.get('clip-path')).toBe('inset(0 var(--coven-folded) 0 0)');
    // Right to left, the same amount is clipped from the other side.
    const mirrored = declarations(sidebar, `[dir="rtl"] ${OFF} .fr-sidebar`);
    expect(mirrored.get('clip-path')).toBe('inset(0 0 0 var(--coven-folded))');
    // Pinned, nothing is clipped and the list fills its own grid track.
    const pinned = declarations(sidebar, `${OFF}[data-sidebar="open"] .fr-sidebar.fr-sidebar`);
    expect(pinned.get('clip-path')).toBe('inset(0)');
    expect(pinned.get('width')).toBe('100%');
  });

  it('centres every avatar, the pin and the search glyph on the folded column', () => {
    const centre = FOLDED_WIDTH / 2;
    const scroll = declarations(sidebar, `${OFF} .fr-conv-scroll`);
    const row = declarations(sidebar, `${OFF} .coven-agent-row`);
    const face = declarations(sidebar, '.coven-agent-face');
    const rowLeft = px(row.get('padding-inline'));
    expect(px(scroll.get('padding-inline')) + rowLeft + px(face.get('width')) / 2).toBe(centre);
    const heading = declarations(sidebar, `${OFF} .coven-sidebar-heading`);
    const pin = declarations(sidebar, `${OFF} .coven-rail-pin`);
    const pinColumn = px(pin.get('grid-template-columns'));
    expect(px(heading.get('padding-inline')) + pinColumn / 2).toBe(centre);
    // A 1px border and half the 14px glyph.
    const search = declarations(sidebar, `${OFF} .coven-agent-search`);
    expect(px(search.get('margin-inline')) + 1 + px(search.get('padding-inline-start')) + 7).toBe(
      centre,
    );
    // The box shares the rows' edges once revealed.
    expect(search.get('margin-inline')).toBe(scroll.get('padding-inline'));
  });

  it('reveals for a resting mouse or keyboard focus only, never a bare :hover a tap could leave on', () => {
    expect(sidebar).not.toMatch(/\.fr-sidebar:hover/);
    expect(sidebar).not.toMatch(/\.fr-sidebar:is\([^)]*:hover/);
    expect(sidebar).toMatch(/\.fr-sidebar:is\(\[data-peek\], :has\(:focus-visible\)\)/);
    // The only hover effect, the avatar lift, needs a real hovering pointer.
    expect(sidebar).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{\s*\n\s*\.coven-chat:not\(\[data-tier="compact"\]\) \.coven-agent-row:hover \.coven-agent-face/,
    );
  });

  it('opens slower than it closes, on the shared curves', () => {
    const revealed = `${OFF} .fr-sidebar:is([data-peek], :has(:focus-visible))`;
    expect(declarations(sidebar, revealed).get('transition')).toBe(
      'clip-path var(--coven-dur-open) var(--coven-ease-out)',
    );
    expect(declarations(sidebar, `${OFF} .fr-sidebar`).get('transition')).toBe(
      'clip-path var(--coven-dur-close) var(--coven-ease-in) 60ms',
    );
  });

  it('animates nothing that lays the list out again', () => {
    const transitions = [...sidebar.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1] ?? '');
    expect(transitions.length).toBeGreaterThan(5);
    for (const value of transitions) {
      expect(value).not.toMatch(/(^|[\s,])(width|height|left|right|top|padding|inset)\s/);
    }
  });

  it('stills every transition and the live ring for reduced motion', () => {
    const reduced = sidebar.match(
      /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/,
    )?.[1];
    for (const target of [
      `${OFF} .fr-sidebar,`,
      `${OFF} .fr-sidebar *`,
      `${OFF} .fr-sidebar::before,`,
    ]) {
      expect(reduced).toContain(target);
    }
    expect(reduced).toContain('transition: none !important;');
    expect(reduced).toMatch(/\.coven-agent-face\[data-live\]::after \{\s*animation: none;/);
  });
});
