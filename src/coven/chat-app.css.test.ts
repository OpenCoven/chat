import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Guards for the inset shell in chat-app.css: a darker frame fills the
 * window and the chat and details panel sit on it as one rounded card.
 *
 * The frame and card only alias the shell's existing colour roles
 * (docs/design-authority.md), so the check reads the stylesheet as text, in
 * the same way as familiars-shell.css.test.ts.
 */

const stylesheet = readFileSync(resolve(process.cwd(), 'src/coven/chat-app.css'), 'utf8');
/** The list's own rules, which load after this stylesheet. */
const sidebar = readFileSync(resolve(process.cwd(), 'src/coven/sidebar/sidebar.css'), 'utf8');

/** The text between a section's opening rule comment and its closing comment. */
function section(name: 'inset frame' | 'inset frame tiers' | 'layered left rail'): string {
  const match = stylesheet.match(
    new RegExp(`/\\* -+ ${name} \\*/([\\s\\S]*?)/\\* end ${name} \\*/`),
  );
  if (!match?.[1]) throw new Error(`chat-app.css has no "${name}" section`);
  return match[1];
}

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(source: string, selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!rule?.[1]) throw new Error(`no rule for ${selector}`);
  const found = new Map<string, string>();
  for (const [, name, value] of rule[1].matchAll(/([a-z-]+):\s*([^;]+);/g)) {
    if (name !== undefined && value !== undefined)
      found.set(name, value.replace(/\s+/g, ' ').trim());
  }
  return found;
}

/** The section with its light-scheme block cut out, and that block alone. */
function schemes(source: string): { dark: string; light: string } {
  const light = source.match(/@media \(prefers-color-scheme: light\) \{([\s\S]*?)\n\}/);
  return {
    dark: light ? source.replace(light[0], '') : source,
    light: light?.[1] ?? '',
  };
}

describe('the inset frame', () => {
  const frame = section('inset frame');
  const { dark, light } = schemes(frame);

  it.each([
    ['--coven-inset', '8px', '8px'],
    ['--coven-card-radius', '12px', '12px'],
    ['--coven-frame-bg', 'var(--bg-base)', 'var(--bg-sunken)'],
    ['--coven-card-bg', 'var(--bg-panel)', 'var(--bg-base)'],
  ])('declares %s as %s in dark and %s in light', (token, darkValue, lightValue) => {
    expect(declarations(dark, '.coven-chat').get(token)).toBe(darkValue);
    // Layout values need no light override; colour aliases must have one.
    const lightRule = light ? declarations(light, '.coven-chat') : new Map<string, string>();
    expect(lightRule.get(token) ?? darkValue).toBe(lightValue);
  });

  it('keeps the frame darker than the card in both schemes', () => {
    // Dark: --bg-base under --bg-panel. Light: --bg-sunken under --bg-base.
    expect(light).toContain('--coven-frame-bg: var(--bg-sunken)');
    expect(light).toContain('--coven-card-bg: var(--bg-base)');
  });

  it('declares the frame colour only here, so the folded avatars follow it', () => {
    const outside = stylesheet.replace(frame, '');
    expect(outside).not.toMatch(/--coven-frame-bg:/);
    expect(outside).not.toMatch(/--coven-card-bg:/);
  });

  it('insets the shell on the top, right and bottom over the frame colour', () => {
    const shell = declarations(dark, '.coven-chat');
    expect(shell.get('box-sizing')).toBe('border-box');
    expect(shell.get('padding-block')).toBe('var(--coven-inset)');
    expect(shell.get('padding-inline')).toBe('0 var(--coven-inset)');
    expect(shell.get('background')).toBe('var(--coven-frame-bg)');
  });

  it('introduces no colour of its own, apart from shadow alphas', () => {
    const withoutShadows = frame
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(?:box-shadow|--coven-card-shadow):[^;]+;/g, '');
    expect(withoutShadows).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(withoutShadows).not.toMatch(/\b(?:rgba?|oklch|hsla?)\(/);
  });

  it('seats the card on the shared raised shadow, which stays very soft', () => {
    expect(declarations(dark, '.coven-chat').get('--coven-card-shadow')).toBe(
      'var(--shadow-raised)',
    );
    const tokens = readFileSync(resolve(process.cwd(), 'src/design/familiars-shell.css'), 'utf8');
    const shadows = [...tokens.matchAll(/--shadow-raised:\s*([^;]+);/g)].map((m) => m[1]);
    expect(shadows.length).toBeGreaterThanOrEqual(2);
    for (const shadow of shadows) {
      const parts = shadow?.match(/^0 (\d)px (\d)px rgba\(\d+, \d+, \d+, (0?\.\d+)\)$/);
      expect(parts, shadow).not.toBeNull();
      const [, y, blur, alpha] = parts ?? [];
      expect(Number(y)).toBeLessThanOrEqual(1);
      expect(Number(blur)).toBeLessThanOrEqual(2);
      expect(Number(alpha)).toBeLessThanOrEqual(0.4);
    }
  });

  it('paints the chat area as the card', () => {
    const thread = declarations(dark, '.coven-chat .fr-thread');
    expect(thread.get('background-color')).toBe('var(--coven-card-bg)');
    expect(thread.get('background')).toBeUndefined();
    expect(thread.get('border-radius')).toBe('var(--coven-card-radius)');
    expect(thread.get('box-shadow')).toBe('var(--coven-card-shadow)');
  });

  it('joins the open details panel to the chat as the card’s right end', () => {
    const joined = declarations(
      dark,
      '.coven-chat[data-tier="wide"][data-inspector="open"] .fr-thread',
    );
    expect(joined.get('border-right')).toBe('0');
    expect(joined.get('border-radius')).toBe(
      'var(--coven-card-radius) 0 0 var(--coven-card-radius)',
    );
    const inspector = declarations(dark, '.coven-chat[data-tier="wide"] .fr-inspector');
    expect(inspector.get('background')).toBe('var(--coven-card-bg)');
    expect(inspector.get('border-radius')).toBe(
      '0 var(--coven-card-radius) var(--coven-card-radius) 0',
    );
  });

  it('sets the familiars list on the frame, with no fill or divider', () => {
    const list = declarations(sidebar, '.coven-chat:not([data-tier="compact"]) .fr-sidebar');
    expect(list.get('background')).toBe('transparent');
    expect(list.get('border-inline-end')).toBe('0');
    expect(list.get('box-shadow')).toBe('none');
  });
});

describe('the inset frame tiers', () => {
  const tiers = section('inset frame tiers');

  it('drops the inset on the compact tier', () => {
    const compact = declarations(tiers, '.coven-chat[data-tier="compact"]');
    expect(compact.get('padding')).toBe('0');
    const thread = declarations(tiers, '.coven-chat[data-tier="compact"] .fr-thread');
    expect(thread.get('border')).toBe('0');
    expect(thread.get('border-radius')).toBe('0');
    expect(thread.get('box-shadow')).toBe('none');
  });

  it('lets the medium drawer run to the window edges past the inset', () => {
    const drawer = declarations(tiers, '.coven-chat[data-tier="medium"] .fr-inspector');
    expect(drawer.get('grid-area')).toBe('auto');
  });

  it('comes after the responsive tier block, so it wins the cascade', () => {
    expect(stylesheet.indexOf('inset frame tiers */')).toBeGreaterThan(
      stylesheet.indexOf('.coven-chat[data-tier="compact"] .fr-thread-familiar'),
    );
  });
});

describe('the composer surface', () => {
  const composer = declarations(stylesheet, '.coven-chat .coven-compact-composer');

  it('uses the raised card fill with a hairline edge', () => {
    expect(composer.get('background')).toBe('var(--bg-raised)');
    expect(composer.get('border-color')).toBe('var(--border-hairline)');
  });

  it('has no color-mix in the resting fill', () => {
    expect(composer.get('background')).not.toContain('color-mix(');
  });
});

/** A length in px from a declaration such as "6px" or "6px 4px" (its first value). */
function px(value: string | undefined): number {
  const match = value?.match(/^(-?\d+(?:\.\d+)?)px/);
  if (!match?.[1]) throw new Error(`not a px length: ${value}`);
  return Number(match[1]);
}

describe('the layered left rail', () => {
  const rail = section('layered left rail') + sidebar;
  const OFF = '.coven-chat:not([data-tier="compact"])';
  const root = declarations(stylesheet, '.coven-chat');
  const avatarColumn = px(root.get('--coven-avatar-rail-w'));
  const layered = declarations(rail, '.coven-chat');

  it('reveals to the width the layout reserves when the list is pinned', () => {
    const layout = readFileSync(resolve(process.cwd(), 'src/coven/chat-layout.tsx'), 'utf8');
    const reveal = Number(/const REVEAL_WIDTH = (\d+);/.exec(layout)?.[1]);
    expect(layered.get('--coven-reveal-w')).toBe(`${reveal}px`);
    expect(avatarColumn).toBe(60);
  });

  it('folds to exactly the avatar column, by clipping rather than resizing', () => {
    const list = declarations(rail, `${OFF} .fr-sidebar`);
    expect(list.get('width')).toBe('var(--coven-reveal-w)');
    expect(list.get('--coven-folded')).toBe(
      'calc(var(--coven-reveal-w) - var(--coven-avatar-rail-w))',
    );
    expect(list.get('clip-path')).toBe('inset(0 var(--coven-folded) 0 0)');
    // Right to left, the same amount is clipped from the other side.
    const mirrored = declarations(rail, `[dir="rtl"] ${OFF} .fr-sidebar`);
    expect(mirrored.get('clip-path')).toBe('inset(0 0 0 var(--coven-folded))');
    // Pinned, nothing is clipped and the list fills its own grid track.
    const pinned = declarations(rail, `${OFF}[data-sidebar="open"] .fr-sidebar.fr-sidebar`);
    expect(pinned.get('clip-path')).toBe('inset(0)');
    expect(pinned.get('width')).toBe('100%');
  });

  it('centres every avatar, the pin and the search glyph on the folded column', () => {
    const centre = avatarColumn / 2;
    const scroll = declarations(rail, `${OFF} .fr-conv-scroll`);
    const row = declarations(rail, `${OFF} .coven-agent-row`);
    const face = declarations(rail, '.coven-agent-face');
    const rowLeft = px(row.get('padding-inline'));
    expect(px(scroll.get('padding-inline')) + rowLeft + px(face.get('width')) / 2).toBe(centre);
    const heading = declarations(rail, `${OFF} .coven-sidebar-heading`);
    const pin = declarations(rail, `${OFF} .coven-rail-pin`);
    const pinColumn = px(pin.get('grid-template-columns'));
    expect(px(heading.get('padding-inline')) + pinColumn / 2).toBe(centre);
    // A 1px border and half the 14px glyph.
    const search = declarations(rail, `${OFF} .coven-agent-search`);
    expect(px(search.get('margin-inline')) + 1 + px(search.get('padding-inline-start')) + 7).toBe(
      centre,
    );
    // The box shares the rows' edges once revealed.
    expect(search.get('margin-inline')).toBe(scroll.get('padding-inline'));
  });

  it('animates only what the compositor can, with no layout property in a transition', () => {
    const transitions = [...rail.matchAll(/transition:\s*([^;]+);/g)].map((m) => m[1] ?? '');
    expect(transitions.length).toBeGreaterThan(5);
    for (const value of transitions) {
      // The grid tracks and the card margin reflow once per open or close; nothing animates size.
      expect(value).not.toMatch(/(^|[\s,])(width|height|left|right|top|padding|inset)\s/);
    }
  });

  it('opens slowly on an ease-out curve and closes faster, so it answers at once', () => {
    expect(px(layered.get('--coven-dur-close')?.replace('ms', 'px'))).toBeLessThan(
      px(layered.get('--coven-dur-open')?.replace('ms', 'px')),
    );
    expect(layered.get('--coven-ease-out')).toMatch(/^cubic-bezier\(/);
    const reveal = declarations(rail, `${OFF} .fr-sidebar:is([data-peek], :has(:focus-visible))`);
    expect(reveal.get('transition')).toBe('clip-path var(--coven-dur-open) var(--coven-ease-out)');
  });

  it('reveals for a resting mouse or keyboard focus only, never a bare :hover a tap could leave on', () => {
    expect(rail).not.toMatch(/\.fr-sidebar:hover/);
    expect(rail).not.toMatch(/\.fr-sidebar:is\([^)]*:hover/);
    expect(rail).toMatch(/\.fr-sidebar:is\(\[data-peek\], :has\(:focus-visible\)\)/);
    // The only hover effect, the avatar lift, needs a real hovering pointer.
    expect(rail).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{\s*\n\s*\.coven-chat:not\(\[data-tier="compact"\]\) \.coven-agent-row:hover \.coven-agent-face/,
    );
  });

  it('stills every transition and the live ring for reduced motion', () => {
    const still = (source: string) =>
      source.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/)?.[1];
    const list = still(sidebar);
    for (const target of [
      `${OFF} .fr-sidebar,`,
      `${OFF} .fr-sidebar *`,
      `${OFF} .fr-sidebar::before,`,
    ]) {
      expect(list).toContain(target);
    }
    expect(list).toMatch(/\.coven-agent-face\[data-live\]::after \{\s*animation: none;/);
    const layers = still(section('layered left rail'));
    for (const target of [
      '.coven-chat[data-tier="wide"] :is(.fr-thread, .fr-inspector, .fr-inspector-inner),',
      '.coven-chat[data-tier="medium"] .fr-inspector',
    ]) {
      expect(layers).toContain(target);
    }
    for (const source of [list, layers]) expect(source).toContain('transition: none !important;');
  });

  it('puts the details panel between the list and the chat card on the wide tier', () => {
    const wide = declarations(rail, '.coven-chat[data-tier="wide"]');
    expect(wide.get('grid-template-columns')).toBe(
      'var(--fr-sidebar-w) var(--fr-inspector-w) minmax(0, 1fr)',
    );
    expect(declarations(rail, '.coven-chat[data-tier="wide"] .fr-thread').get('grid-column')).toBe(
      '3',
    );
    expect(
      declarations(rail, '.coven-chat[data-tier="wide"] .fr-inspector').get('grid-column'),
    ).toBe('2');
    // Open, the card tucks over the panel by its own radius.
    expect(
      declarations(rail, '.coven-chat[data-tier="wide"][data-inspector="open"] .fr-thread').get(
        'margin-left',
      ),
    ).toBe('calc(-1 * var(--coven-card-radius))');
    // And the resize handle ends where the card begins, so all of it can be hit.
    expect(
      declarations(rail, '.coven-chat[data-tier="wide"] .coven-inspector-resizer').get('right'),
    ).toBe('var(--coven-card-radius)');
  });

  it('opens the medium details drawer beside the avatars instead of over them', () => {
    const drawer = declarations(rail, '.coven-chat[data-tier="medium"] .fr-inspector');
    expect(drawer.get('inset-inline')).toBe('calc(var(--fr-sidebar-w) + var(--coven-inset)) auto');
    expect(drawer.get('width')).toBe(
      'min(360px, calc(100% - var(--fr-sidebar-w) - 2 * var(--coven-inset)))',
    );
  });

  it('comes last, so it wins the cascade over the tier and inset rules', () => {
    expect(stylesheet.indexOf('/* end layered left rail */')).toBeGreaterThan(
      stylesheet.indexOf('/* end inset frame tiers */'),
    );
    expect(stylesheet.trimEnd().endsWith('/* end layered left rail */')).toBe(true);
  });
});
