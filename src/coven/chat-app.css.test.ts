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

/** The text between a section's opening rule comment and its closing comment. */
function section(name: 'inset frame' | 'inset frame tiers'): string {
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
    // Dark: --bg-base (#0c0c0e) under --bg-panel (#141416).
    // Light: --bg-sunken (#ebebef) under --bg-base (#f7f7f9).
    expect(light).toContain('--coven-frame-bg: var(--bg-sunken)');
    expect(light).toContain('--coven-card-bg: var(--bg-base)');
  });

  it('declares the frame colour only here, so the avatar rail follows it', () => {
    const outside = stylesheet.replace(frame, '');
    expect(outside).not.toMatch(/--coven-frame-bg:/);
    expect(outside).not.toMatch(/--coven-card-bg:/);
  });

  it('insets the shell on the top, right and bottom over the frame colour', () => {
    const shell = declarations(dark, '.coven-chat');
    expect(shell.get('box-sizing')).toBe('border-box');
    expect(shell.get('padding')).toBe('var(--coven-inset) var(--coven-inset) var(--coven-inset) 0');
    expect(shell.get('background')).toBe('var(--coven-frame-bg)');
  });

  it('introduces no colour of its own, apart from shadow alphas', () => {
    const withoutShadows = frame
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(?:box-shadow|--coven-card-shadow):[^;]+;/g, '');
    expect(withoutShadows).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(withoutShadows).not.toMatch(/\b(?:rgba?|oklch|hsla?)\(/);
  });

  it('keeps the card shadow very soft: at most 0 1px 2px at a low black alpha', () => {
    const shadows = [...frame.matchAll(/--coven-card-shadow:\s*([^;]+);/g)].map((m) => m[1]);
    expect(shadows.length).toBeGreaterThanOrEqual(2);
    for (const shadow of shadows) {
      const parts = shadow?.match(/^0 (\d)px (\d)px rgba\(0, 0, 0, (0?\.\d+)\)$/);
      expect(parts, shadow).not.toBeNull();
      const [, y, blur, alpha] = parts ?? [];
      expect(Number(y)).toBeLessThanOrEqual(1);
      expect(Number(blur)).toBeLessThanOrEqual(2);
      expect(Number(alpha)).toBeLessThanOrEqual(0.4);
    }
  });

  it('paints the chat area as the card under its radial highlight', () => {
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
    const sidebar = declarations(dark, '.coven-chat:not([data-tier="compact"]) .fr-sidebar');
    expect(sidebar.get('background')).toBe('transparent');
    expect(sidebar.get('border-right')).toBe('0');
    expect(sidebar.get('box-shadow')).toBe('none');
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

  it('reaches the avatar rail and the details tab through the inset to the window edges', () => {
    const rail = declarations(tiers, '.coven-chat:not([data-tier="compact"]) .coven-avatar-rail');
    expect(rail.get('margin-block')).toBe('calc(-1 * var(--coven-inset))');
    const tab = declarations(
      tiers,
      '.coven-chat:not([data-tier="compact"]) .coven-rail-tab--right',
    );
    expect(tab.get('--coven-rail-tab-bg')).toBe('transparent');
    expect(tab.get('margin')).toBe(
      'calc(-1 * var(--coven-inset)) calc(-1 * var(--coven-inset)) calc(-1 * var(--coven-inset)) var(--coven-inset)',
    );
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
